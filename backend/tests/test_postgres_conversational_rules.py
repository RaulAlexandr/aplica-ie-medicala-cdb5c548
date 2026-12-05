"""PostgreSQL idempotency proof for conversational proposal and approval retries."""

import asyncio
import os
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.automations.models import AutomationRule
from app.conversational_rules.models import ConversationalRuleProposal
from app.database import get_db
from app.main import app


@pytest.fixture
async def postgres_conversational_rules():
    url = os.getenv("TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
    if not url or not url.startswith("postgresql+"):
        pytest.skip("TEST_DATABASE_URL must point to PostgreSQL")
    engine = create_async_engine(url, pool_pre_ping=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, sessions
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.postgres
async def test_parallel_propose_and_approve_retries_create_one_rule(postgres_conversational_rules):
    client, sessions = postgres_conversational_rules
    registered = await client.post("/api/auth/register", json={
        "clinic_name": f"T29 {uuid4().hex[:8]}", "full_name": "Manager fictiv",
        "email": f"manager-{uuid4().hex}@example.com", "password": "correct horse battery staple",
    })
    assert registered.status_code == 201, registered.text
    auth = {"Authorization": f"Bearer {registered.json()['access_token']}"}
    clinic_id = UUID((await client.get("/api/auth/me", headers=auth)).json()["clinic_id"])
    request_id = str(uuid4())
    request_body = {"description": "Verifică materialele pentru șapte zile", "client_request_id": request_id}

    async def propose_once():
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as parallel_client:
            return await parallel_client.post("/api/conversational-rules/proposals", headers=auth, json=request_body)

    proposals = await asyncio.gather(propose_once(), propose_once())
    assert all(response.status_code in {200, 201} for response in proposals), [response.text for response in proposals]
    assert proposals[0].json()["id"] == proposals[1].json()["id"]
    proposal_id = proposals[0].json()["id"]

    async def approve_once():
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as parallel_client:
            return await parallel_client.post(f"/api/conversational-rules/proposals/{proposal_id}/approve", headers=auth, json={})

    approvals = await asyncio.gather(approve_once(), approve_once())
    assert all(response.status_code == 200 for response in approvals), [response.text for response in approvals]
    assert approvals[0].json()["id"] == approvals[1].json()["id"]
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ConversationalRuleProposal).where(
            ConversationalRuleProposal.clinic_id == clinic_id,
            ConversationalRuleProposal.client_request_id == request_id,
        )) == 1
        assert await db.scalar(select(func.count()).select_from(AutomationRule).where(
            AutomationRule.conversational_proposal_id == UUID(proposal_id),
        )) == 1
