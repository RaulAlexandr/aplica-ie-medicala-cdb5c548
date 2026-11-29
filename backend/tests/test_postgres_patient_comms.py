"""T15 on PostgreSQL: migration up/down, unique idempotency key under concurrency, two simultaneous queue runs."""
import asyncio
import os
import subprocess
from contextvars import ContextVar
from datetime import UTC, date, datetime, time, timedelta
from urllib.parse import urlparse, urlunparse
from uuid import uuid4
from zoneinfo import ZoneInfo

import asyncpg
import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.appointments.router import AppointmentUpdate, update_appointment
from app.comms import adapters, service
from app.comms.models import CommConsent, CommOutbox, CommOutboxEvent, CommSettings
from app.database import Appointment, AppointmentHistory, Clinic, Patient, Room, User
from app.locations.models import ClinicLocation

pytestmark = pytest.mark.postgres
ZONE = ZoneInfo("Europe/Bucharest")
NEW_TABLES = {"comm_consents", "comm_template_versions", "comm_settings", "comm_outbox", "comm_outbox_events"}
SYNC_TIMEOUT = 10
_sync_role = ContextVar("t15_pg_sync_role", default=None)


def dsn(url, name):
    p = urlparse(url.replace("+asyncpg", ""))
    return urlunparse(p._replace(scheme="postgresql", path=f"/{name}"))


async def alembic(url, *args):
    env = {**os.environ, "DATABASE_URL": url, "JWT_SECRET": "t15-ci", "ENVIRONMENT": "test"}
    return await asyncio.to_thread(subprocess.run, ["alembic", *args], cwd=os.path.dirname(__file__) + "/..", env=env, capture_output=True, text=True)


@pytest.fixture
async def tempdb():
    source = os.getenv("TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
    if not source or not source.startswith("postgresql+"):
        pytest.skip("PostgreSQL CI URL required")
    name = "t15_" + uuid4().hex[:12]
    admin = await asyncpg.connect(dsn(source, "postgres"))
    await admin.execute(f'CREATE DATABASE "{name}"')
    await admin.close()
    try:
        yield source.rsplit("/", 1)[0] + f"/{name}", name
    finally:
        admin = await asyncpg.connect(dsn(source, "postgres"))
        await admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        await admin.close()


async def tables(url, name):
    conn = await asyncpg.connect(dsn(url, name))
    try:
        return {r["tablename"] for r in await conn.fetch("select tablename from pg_tables where schemaname='public'")}
    finally:
        await conn.close()


@pytest.fixture
async def migrated(tempdb):
    url, name = tempdb
    up = await alembic(url, "upgrade", "head")
    assert up.returncode == 0, up.stdout + up.stderr
    engine = create_async_engine(url)
    try:
        yield url, name, async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


async def seed(sessions, appointments=1, first_start=None):
    first_start = first_start or datetime.combine(date.today() + timedelta(days=30), time(10), tzinfo=ZONE)
    async with sessions() as s:
        clinic = Clinic(name="Clinică fictivă", timezone="Europe/Bucharest")
        s.add(clinic)
        await s.flush()
        location = ClinicLocation(clinic_id=clinic.id, name="Principal")
        s.add(location)
        await s.flush()
        user = User(clinic_id=clinic.id, email=f"{uuid4().hex}@example.com", password_hash="x", full_name="Medic Fictiv", role="doctor")
        patient = Patient(clinic_id=clinic.id, first_name="Ana", last_name="Fictiv", phone="+40700000001", email="ana@example.com")
        room = Room(clinic_id=clinic.id, location_id=location.id, name="Cabinet 1")
        s.add_all([user, patient, room])
        await s.flush()
        s.add_all([CommConsent(clinic_id=clinic.id, patient_id=patient.id, channel=c, granted=True, source="in_person", recorded_by_id=user.id) for c in ("sms", "email")])
        items = []
        for i in range(appointments):
            start = (first_start + timedelta(hours=i)).astimezone(UTC)
            item = Appointment(clinic_id=clinic.id, patient_id=patient.id, doctor_id=user.id, room_id=room.id, starts_at=start, ends_at=start + timedelta(minutes=30), duration_minutes=30, status="scheduled", appointment_type="Control fictiv")
            s.add(item)
            items.append(item)
        await s.commit()
        return clinic.id, user.id, items


@pytest.mark.asyncio
async def test_t15_migration_up_down_up(tempdb):
    url, name = tempdb
    assert (await alembic(url, "upgrade", "head")).returncode == 0
    assert NEW_TABLES <= await tables(url, name)
    down = await alembic(url, "downgrade", "w2_merge_a1")
    assert down.returncode == 0, down.stdout + down.stderr
    assert not (NEW_TABLES & await tables(url, name))
    again = await alembic(url, "upgrade", "head")
    assert again.returncode == 0 and NEW_TABLES <= await tables(url, name)


@pytest.mark.asyncio
async def test_same_event_from_many_connections_queues_one_message(migrated):
    _url, _name, sessions = migrated
    clinic_id, user_id, (appt,) = await seed(sessions)

    async def fire():
        async with sessions() as s:
            fresh = await s.get(Appointment, appt.id)
            queued = await service.enqueue(s, fresh, "confirmation", "sms", datetime.now(UTC), user_id)
            await s.commit()
            return queued

    results = await asyncio.gather(*(fire() for _ in range(10)))
    assert results.count(True) == 1
    async with sessions() as s:
        assert await s.scalar(select(func.count(CommOutbox.id)).where(CommOutbox.appointment_id == appt.id)) == 1
        assert await s.scalar(select(func.count(CommOutboxEvent.id)).where(CommOutboxEvent.clinic_id == clinic_id)) == 1


@pytest.mark.asyncio
async def test_unique_key_is_enforced_by_the_database(migrated):
    _url, _name, sessions = migrated
    clinic_id, _user_id, (appt,) = await seed(sessions)
    key = service.idempotency_key(appt.id, appt.patient_id, "reminder", "sms", appt.starts_at)
    async with sessions() as s:
        for _ in range(2):
            s.add(CommOutbox(clinic_id=clinic_id, patient_id=appt.patient_id, appointment_id=appt.id, message_type="reminder", channel="sms", appointment_starts_at=appt.starts_at, idempotency_key=key, status="pending", scheduled_for=datetime.now(UTC)))
        with pytest.raises(IntegrityError):
            await s.commit()


@pytest.mark.asyncio
async def test_concurrent_sync_of_the_same_appointment_queues_each_message_once(migrated):
    _url, _name, sessions = migrated
    _clinic, user_id, (appt,) = await seed(sessions)

    async def fire():
        async with sessions() as s:
            await service.sync_appointment(s, await s.get(Appointment, appt.id), user_id)
            await s.commit()

    await asyncio.gather(*(fire() for _ in range(6)))
    async with sessions() as s:
        found = (await s.scalars(select(CommOutbox).where(CommOutbox.appointment_id == appt.id))).all()
    assert sorted((r.message_type, r.channel) for r in found) == [("confirmation", "email"), ("confirmation", "sms"), ("reminder", "email"), ("reminder", "sms")]


@pytest.mark.asyncio
async def test_patient_return_reactivates_only_current_consent_and_preserves_sent_and_history(migrated):
    _url, _name, sessions = migrated
    clinic_id, user_id, (appt,) = await seed(sessions)
    async with sessions() as s:
        s.add(CommSettings(clinic_id=clinic_id, quiet_start=time(0), quiet_end=time(0)))
        await service.sync_appointment(s, await s.get(Appointment, appt.id), user_id)
        await s.commit()
    async with sessions() as s:
        patient_a = await s.get(Patient, appt.patient_id)
        patient_b = Patient(clinic_id=clinic_id, first_name="Mihai", last_name="Fictiv", phone="+40700000002", email="mihai@example.com")
        s.add(patient_b)
        await s.flush()
        s.add(CommConsent(clinic_id=clinic_id, patient_id=patient_b.id, channel="email", granted=True, source="in_person", recorded_by_id=user_id))
        await s.commit()
        patient_a_id, patient_b_id = patient_a.id, patient_b.id

    async with sessions() as s:
        sent_confirmation = await s.scalar(select(CommOutbox).where(
            CommOutbox.appointment_id == appt.id, CommOutbox.message_type == "confirmation", CommOutbox.channel == "sms"
        ))
        now = datetime.now(UTC) + timedelta(minutes=2)
        sent_confirmation.scheduled_for = now - timedelta(minutes=1)
        s.add(CommConsent(clinic_id=clinic_id, patient_id=patient_a_id, channel="email", granted=False, source="in_person", recorded_by_id=user_id, recorded_at=now + timedelta(seconds=1)))
        await s.commit()
        await service.process_due(s, now=now)
        await s.commit()
    async with sessions() as s:
        sent_confirmation = await s.get(CommOutbox, sent_confirmation.id)
        assert sent_confirmation.status == "sent" and sent_confirmation.attempts == 1

    async def change_patient(patient_id):
        async with sessions() as s:
            return await update_appointment(appt.id, AppointmentUpdate(patient_id=patient_id), s, await s.get(User, user_id))

    await change_patient(patient_b_id)
    await change_patient(patient_a_id)
    # A's sent confirmation stays sent; only its SMS reminder is eligible to revive.
    async with sessions() as s:
        outbox = (await s.scalars(select(CommOutbox).where(CommOutbox.appointment_id == appt.id))).all()
        events = (await s.scalars(select(CommOutboxEvent).where(CommOutboxEvent.clinic_id == clinic_id).order_by(CommOutboxEvent.occurred_at, CommOutboxEvent.id))).all()
        appointment_history = (await s.scalars(select(AppointmentHistory).where(AppointmentHistory.appointment_id == appt.id))).all()
    by_key = {(row.patient_id, row.message_type, row.channel): row for row in outbox}
    assert by_key[(patient_a_id, "confirmation", "sms")].status == "sent"
    assert by_key[(patient_a_id, "confirmation", "sms")].attempts == 1
    assert by_key[(patient_a_id, "reminder", "sms")].status == "pending"
    assert by_key[(patient_a_id, "confirmation", "email")].status == "cancelled"
    assert by_key[(patient_a_id, "reminder", "email")].status == "cancelled"
    assert {row.status for row in outbox if row.patient_id == patient_b_id} == {"cancelled"}
    reminder_events = [event for event in events if event.outbox_id == by_key[(patient_a_id, "reminder", "sms")].id]
    assert [(event.from_status, event.to_status, event.reason) for event in reminder_events] == [
        (None, "pending", "queued"), ("pending", "cancelled", "patient_changed"), ("cancelled", "pending", "revived")
    ]
    assert len(appointment_history) == 2

    await change_patient(patient_a_id)
    async with sessions() as s:
        repeated_run = await service.process_due(s, now=now)
        await s.commit()
    async with sessions() as s:
        outbox = (await s.scalars(select(CommOutbox).where(CommOutbox.appointment_id == appt.id))).all()
        events = (await s.scalars(select(CommOutboxEvent).where(CommOutboxEvent.clinic_id == clinic_id).order_by(CommOutboxEvent.occurred_at, CommOutboxEvent.id))).all()
    assert len(outbox) == 6
    assert len(events) == 13
    assert next(row for row in outbox if row.id == sent_confirmation.id).attempts == 1
    assert repeated_run["sent"] == 0


@pytest.mark.asyncio
async def test_concurrent_patient_updates_use_real_lock_without_duplicate_outbox_events(migrated):
    url, name, sessions = migrated
    clinic_id, user_id, (appt,) = await seed(sessions)
    async with sessions() as s:
        await service.sync_appointment(s, await s.get(Appointment, appt.id), user_id)
        patient_b = Patient(clinic_id=clinic_id, first_name="Mihai", last_name="Fictiv", phone="+40700000002", email="mihai@example.com")
        s.add(patient_b)
        await s.flush()
        s.add_all([
            CommConsent(clinic_id=clinic_id, patient_id=patient_b.id, channel=channel, granted=True, source="in_person", recorded_by_id=user_id)
            for channel in ("sms", "email")
        ])
        await s.commit()
        patient_a_id, patient_b_id = appt.patient_id, patient_b.id
    locked, release, contender_at_lock = asyncio.Event(), asyncio.Event(), asyncio.Event()
    winner_paused = False

    def is_appointment_lock(statement):
        return getattr(statement, "_for_update_arg", None) is not None and any(
            table.name == "appointments" for table in statement.get_final_froms()
        )

    class GatedSession(AsyncSession):
        async def scalar(self, statement, *args, **kwargs):
            nonlocal winner_paused
            is_lock = is_appointment_lock(statement)
            role = _sync_role.get()
            if is_lock and role == "contender":
                contender_at_lock.set()
            result = await super().scalar(statement, *args, **kwargs)
            if is_lock and role == "winner" and not winner_paused:
                winner_paused = True
                locked.set()
                try:
                    await asyncio.wait_for(release.wait(), SYNC_TIMEOUT)
                except TimeoutError as exc:
                    raise AssertionError("Timed out while winner held the real appointment row lock") from exc
            return result

    engine = create_async_engine(url, pool_pre_ping=True)
    gated_sessions = async_sessionmaker(engine, expire_on_commit=False, class_=GatedSession)

    async def update_as(role):
        token = _sync_role.set(role)
        try:
            async with gated_sessions() as s:
                user = await s.get(User, user_id)
                return await update_appointment(appt.id, AppointmentUpdate(patient_id=patient_b_id), s, user)
        finally:
            _sync_role.reset(token)

    async def wait_for_lock_wait():
        await asyncio.wait_for(contender_at_lock.wait(), SYNC_TIMEOUT)
        deadline = asyncio.get_running_loop().time() + SYNC_TIMEOUT
        while asyncio.get_running_loop().time() < deadline:
            conn = await asyncio.wait_for(asyncpg.connect(dsn(url, "postgres")), SYNC_TIMEOUT)
            try:
                waiting = await conn.fetchval(
                    "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock')", name
                )
            finally:
                await conn.close()
            if waiting:
                return
            await asyncio.sleep(0.025)
        raise AssertionError("Timed out waiting for PostgreSQL to report the contender blocked on a row lock")

    winner = asyncio.create_task(update_as("winner"))
    contender = None
    try:
        await asyncio.wait_for(locked.wait(), SYNC_TIMEOUT)
        contender = asyncio.create_task(update_as("contender"))
        await wait_for_lock_wait()
        release.set()
        await asyncio.wait_for(asyncio.gather(winner, contender), SYNC_TIMEOUT * 2)
    finally:
        release.set()
        if not winner.done():
            winner.cancel()
        if contender and not contender.done():
            contender.cancel()
        await asyncio.gather(winner, *( [contender] if contender else []), return_exceptions=True)
        await engine.dispose()

    async with sessions() as s:
        outbox = (await s.scalars(select(CommOutbox).where(CommOutbox.appointment_id == appt.id))).all()
        events = (await s.scalars(select(CommOutboxEvent).where(CommOutboxEvent.clinic_id == clinic_id).order_by(CommOutboxEvent.occurred_at, CommOutboxEvent.id))).all()
        history = (await s.scalars(select(AppointmentHistory).where(AppointmentHistory.appointment_id == appt.id).order_by(AppointmentHistory.occurred_at, AppointmentHistory.id))).all()
        final_appointment = await s.get(Appointment, appt.id)
    assert final_appointment.patient_id == patient_b_id
    assert len(history) == 2
    assert [item.action for item in history] == ["updated", "updated"]
    assert [item.details["previous"]["patient_id"] for item in history] == [str(patient_a_id), str(patient_b_id)]
    assert sorted((row.patient_id, row.message_type, row.channel) for row in outbox) == sorted(
        (patient_id, message_type, channel)
        for patient_id in (patient_a_id, patient_b_id)
        for message_type, channel in (("confirmation", "email"), ("confirmation", "sms"), ("reminder", "email"), ("reminder", "sms"))
    )
    by_key = {(row.patient_id, row.message_type, row.channel): row for row in outbox}
    assert all(by_key[(patient_a_id, message_type, channel)].status == "cancelled" for message_type, channel in (("confirmation", "email"), ("confirmation", "sms"), ("reminder", "email"), ("reminder", "sms")))
    assert all(by_key[(patient_b_id, message_type, channel)].status == "pending" for message_type, channel in (("confirmation", "email"), ("confirmation", "sms"), ("reminder", "email"), ("reminder", "sms")))
    for message_type, channel in (("confirmation", "email"), ("confirmation", "sms"), ("reminder", "email"), ("reminder", "sms")):
        old_row = by_key[(patient_a_id, message_type, channel)]
        old_events = [event for event in events if event.outbox_id == old_row.id]
        assert [(event.from_status, event.to_status, event.reason) for event in old_events] == [
            (None, "pending", "queued"), ("pending", "cancelled", "patient_changed")
        ]
        new_row = by_key[(patient_b_id, message_type, channel)]
        new_events = [event for event in events if event.outbox_id == new_row.id]
        assert [(event.from_status, event.to_status, event.reason) for event in new_events] == [(None, "pending", "queued")]
    assert len(events) == 12 and len({row.idempotency_key for row in outbox}) == 8


@pytest.mark.asyncio
async def test_two_simultaneous_queue_runs_never_send_the_same_message_twice(migrated, monkeypatch):
    _url, _name, sessions = migrated
    first = datetime.combine(date.today() + timedelta(days=30), time(10), tzinfo=ZONE)
    _clinic, user_id, items = await seed(sessions, appointments=10, first_start=first)
    async with sessions() as s:
        for item in items:
            await service.sync_appointment(s, await s.get(Appointment, item.id), user_id)
        await s.commit()
    calls = []

    class Counting:
        name = "counting"

        async def send(self, channel, recipient, subject, body):
            calls.append((channel, subject, body))
            await asyncio.sleep(0.02)  # keep the row locked long enough for the other run to overlap
            return adapters.SendResult(provider_ref=f"c-{len(calls)}")

    monkeypatch.setattr(adapters, "get_adapter", Counting)
    now = (first - timedelta(minutes=1)).astimezone(UTC)  # 09:59 local: every message is due, no appointment has started

    async def run():
        async with sessions() as s:
            return await service.process_due(s, now=now)

    one, two = await asyncio.gather(run(), run())
    async with sessions() as s:
        statuses = [r.status for r in (await s.scalars(select(CommOutbox))).all()]
        attempts = [r.attempts for r in (await s.scalars(select(CommOutbox))).all()]
    assert statuses.count("sent") == 40 and set(statuses) == {"sent"} and max(attempts) == 1
    assert len(calls) == 40 and one["sent"] + two["sent"] == 40 and one["sent"] > 0 and two["sent"] > 0
