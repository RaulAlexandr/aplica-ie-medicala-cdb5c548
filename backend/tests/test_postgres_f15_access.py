"""F15 on PostgreSQL: migration upgrade/downgrade, uniqueness and OFF-only rows, plus one API round-trip."""
import asyncio
import os
import subprocess
from urllib.parse import parse_qs, urlparse, urlunparse
from uuid import uuid4

import asyncpg
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import get_db
from app.main import app
from tests.alembic_helpers import configured_alembic_head

pytestmark = pytest.mark.postgres
PASSWORD = "correct horse battery staple"


def dsn(url, name):
    parsed = urlparse(url.replace("+asyncpg", ""))
    return urlunparse(parsed._replace(scheme="postgresql", path=f"/{name}"))


async def alembic(url, *args):
    env = {**os.environ, "DATABASE_URL": url, "JWT_SECRET": "f15-ci", "ENVIRONMENT": "test"}
    return await asyncio.to_thread(subprocess.run, ["alembic", *args], cwd=os.path.dirname(__file__) + "/..",
                                   env=env, capture_output=True, text=True)


@pytest.fixture
async def tempdb():
    source = os.getenv("TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
    if not source or not source.startswith("postgresql+"):
        pytest.skip("PostgreSQL CI URL required")
    name = "f15_" + uuid4().hex[:12]
    admin = await asyncpg.connect(dsn(source, "postgres"))
    await admin.execute(f'CREATE DATABASE "{name}"')
    await admin.close()
    try:
        yield source.rsplit("/", 1)[0] + f"/{name}", name
    finally:
        admin = await asyncpg.connect(dsn(source, "postgres"))
        await admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        await admin.close()


async def test_f15_migration_uniqueness_and_downgrade(tempdb):
    url, name = tempdb
    base = await alembic(url, "upgrade", "int10_merge_heads")
    assert base.returncode == 0, base.stdout + base.stderr
    clinic, user = str(uuid4()), str(uuid4())
    c = await asyncpg.connect(dsn(url, name))
    try:
        await c.execute("INSERT INTO clinics(id,name,timezone,created_at,updated_at) VALUES($1,'F15 fictiv','Europe/Bucharest',now(),now())", clinic)
        await c.execute("INSERT INTO users(id,clinic_id,email,password_hash,full_name,role,is_active,created_at,updated_at) VALUES($1,$2,$3,'x','Recepție fictivă','reception',true,now(),now())", user, clinic, f"{user}@example.com")
    finally:
        await c.close()
    upgraded = await alembic(url, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    c = await asyncpg.connect(dsn(url, name))
    try:
        assert await c.fetchval("SELECT version_num FROM alembic_version") == configured_alembic_head()
        assert await c.fetchval("SELECT count(*) FROM staff_access_overrides") == 0  # no backfill: absence means ON
        await c.execute("INSERT INTO staff_access_overrides(id,clinic_id,user_id,key) VALUES($1,$2,$3,'finance')", str(uuid4()), clinic, user)
        assert await c.fetchval("SELECT allowed FROM staff_access_overrides") is False
        with pytest.raises(asyncpg.UniqueViolationError):
            await c.execute("INSERT INTO staff_access_overrides(id,clinic_id,user_id,key) VALUES($1,$2,$3,'finance')", str(uuid4()), clinic, user)
        with pytest.raises(asyncpg.CheckViolationError):
            await c.execute("INSERT INTO staff_access_overrides(id,clinic_id,user_id,key,allowed) VALUES($1,$2,$3,'patients',true)", str(uuid4()), clinic, user)
        with pytest.raises(asyncpg.ForeignKeyViolationError):
            await c.execute("INSERT INTO staff_access_overrides(id,clinic_id,user_id,key) VALUES($1,$2,$3,'patients')", str(uuid4()), clinic, str(uuid4()))
    finally:
        await c.close()
    downgraded = await alembic(url, "downgrade", "int10_merge_heads")
    assert downgraded.returncode == 0, downgraded.stdout + downgraded.stderr
    c = await asyncpg.connect(dsn(url, name))
    try:
        assert await c.fetchval("SELECT to_regclass('staff_access_overrides')") is None
        assert await c.fetchval("SELECT version_num FROM alembic_version") == "int10_merge_heads"
    finally:
        await c.close()
    again = await alembic(url, "upgrade", "head")
    assert again.returncode == 0, again.stdout + again.stderr


async def test_f15_api_round_trip_on_postgres(tempdb):
    url, _ = tempdb
    upgraded = await alembic(url, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            registered = await client.post("/api/auth/register", json={"clinic_name": "Clinica PG F15", "full_name": "Manager Fictiv", "email": f"m-{uuid4().hex[:8]}@example.com", "password": PASSWORD})
            manager = {"Authorization": f"Bearer {registered.json()['access_token']}"}
            email = f"r-{uuid4().hex[:8]}@example.com"
            invitation = await client.post("/api/staff/invitations", headers=manager, json={"email": email, "full_name": "Recepție fictivă", "role": "reception"})
            token = parse_qs(urlparse(invitation.json()["invitation_url"]).query)["token"][0]
            staff_id = (await client.post("/api/staff/invitations/accept", params={"token": token}, json={"password": PASSWORD})).json()["id"]
            login = await client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
            reception = {"Authorization": f"Bearer {login.json()['access_token']}"}
            path = f"/api/staff/members/{staff_id}/access"
            for _ in range(2):  # repeating the same change is idempotent
                off = await client.put(path, headers=manager, json={"domains": {"patients": False}})
                assert off.status_code == 200 and off.json()["domains"]["patients"] is False
            assert (await client.get("/api/patients", headers=reception)).status_code == 403
            on = await client.put(path, headers=manager, json={"domains": {"patients": True}})
            assert on.status_code == 200 and on.json()["domains"]["patients"] is True
            assert (await client.get("/api/patients", headers=reception)).status_code == 200
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()
    c = await asyncpg.connect(url.replace("+asyncpg", ""))
    try:
        assert await c.fetchval("SELECT count(*) FROM staff_access_overrides") == 0
        assert await c.fetchval("SELECT count(*) FROM audit_events WHERE entity_type='staff_access'") == 2
    finally:
        await c.close()
