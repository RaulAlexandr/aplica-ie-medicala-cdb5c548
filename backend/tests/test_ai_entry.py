from datetime import UTC, datetime
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import create_access_token
from app.database import (
    AIEntryProposal,
    Appointment,
    Base,
    ClinicalDocument,
    ClinicalNote,
    Room,
    User,
    get_db,
)
from app.locations.models import ClinicLocation
from app.main import app


@pytest.fixture
async def ai_client():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client, sessions
    app.dependency_overrides.clear()
    await engine.dispose()


async def register(client, email, clinic="AI fictional clinic"):
    response = await client.post("/api/auth/register", json={
        "clinic_name": clinic, "full_name": email.split("@")[0], "email": email,
        "password": "correct horse battery staple",
    })
    assert response.status_code == 201, response.text
    return response.json()


def auth(token):
    return {"Authorization": f"Bearer {token}"}


async def patient(client, token):
    response = await client.post("/api/patients", headers=auth(token), json={
        "first_name": "Pacient fictiv", "last_name": "AI",
    })
    assert response.status_code == 201, response.text
    return response.json()["id"]


async def add_user(sessions, clinic_id, email, role):
    user = User(id=uuid4(), clinic_id=clinic_id, email=email, password_hash="unused",
                full_name=email, role=role, is_active=True)
    async with sessions() as db:
        db.add(user)
        await db.commit()
    return user


@pytest.mark.asyncio
async def test_text_proposal_is_author_only_editable_confirmed_once_and_reloadable(ai_client):
    client, sessions = ai_client
    owner = await register(client, "owner@example.com")
    owner_auth = auth(owner["access_token"])
    owner_user = (await client.get("/api/auth/me", headers=owner_auth)).json()
    patient_id = await patient(client, owner["access_token"])
    created = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                json={"source_kind": "text", "content": "note: text clinic introdus"})
    assert created.status_code == 201, created.text
    proposal = created.json()
    assert proposal["status"] == "proposed" and proposal["source"]["kind"] == "text"
    assert proposal["source"]["content"] == "note: text clinic introdus"
    assert proposal["author_id"] == owner_user["id"]

    stranger = await add_user(sessions, owner_user["clinic_id"], "stranger@example.com", "doctor")
    stranger_auth = auth(create_access_token(stranger))
    assert (await client.get(f"/api/ai-entry/patients/{patient_id}/proposals", headers=stranger_auth)).json() == []
    assert (await client.post(f"/api/ai-entry/proposals/{proposal['id']}/confirm", headers=stranger_auth,
                              json={"note_type": "note", "content": "alt text"})).status_code == 404

    confirmation = {"note_type": "alert", "content": "text revizuit de clinician"}
    first = await client.post(f"/api/ai-entry/proposals/{proposal['id']}/confirm", headers=owner_auth, json=confirmation)
    second = await client.post(f"/api/ai-entry/proposals/{proposal['id']}/confirm", headers=owner_auth, json=confirmation)
    assert first.status_code == second.status_code == 200
    assert first.json()["note"]["id"] == second.json()["note"]["id"]
    assert first.json()["note"]["status"] == "draft"
    assert first.json()["note"]["content"] == confirmation["content"]
    assert first.json()["note"]["is_alert"] is True
    assert first.json()["source"]["kind"] == "text"
    assert first.json()["source"]["content"] == "note: text clinic introdus"
    reloaded = await client.get(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth)
    assert reloaded.json()[0]["note_id"] == first.json()["note"]["id"]
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ClinicalNote)) == 1
        assert await db.scalar(select(func.count()).select_from(AIEntryProposal)) == 1


@pytest.mark.asyncio
async def test_document_source_fingerprint_and_archive_are_revalidated_on_confirmation(ai_client):
    client, sessions = ai_client
    owner = await register(client, "doc-owner@example.com")
    owner_auth = auth(owner["access_token"])
    owner_user = (await client.get("/api/auth/me", headers=owner_auth)).json()
    patient_id = await patient(client, owner["access_token"])
    document = ClinicalDocument(
        clinic_id=owner_user["clinic_id"], patient_id=patient_id, category="document",
        original_filename="fictiv.pdf", content_type="application/pdf", size_bytes=5, sha256="a" * 64,
        storage_key=uuid4().hex, uploaded_by_id=owner_user["id"], status="active",
    )
    async with sessions() as db:
        db.add(document)
        await db.commit()
        document_id = str(document.id)
    created = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                json={"source_kind": "document", "document_id": document_id,
                                      "content": "note: extras furnizate manual"})
    assert created.status_code == 201, created.text
    assert created.json()["source"]["fingerprint"] == "a" * 64
    async with sessions() as db:
        stored = await db.get(ClinicalDocument, document.id)
        stored.sha256 = "b" * 64
        await db.commit()
    changed = await client.post(f"/api/ai-entry/proposals/{created.json()['id']}/confirm", headers=owner_auth,
                                json={"note_type": "note", "content": "nu se persistă"})
    assert changed.status_code == 409
    replacement = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                    json={"source_kind": "document", "document_id": document_id,
                                          "content": "note: excerpt furnizat manual"})
    assert replacement.status_code == 201
    archived = await client.post(f"/api/documents/{document_id}/archive", headers=owner_auth,
                                 json={"reason": "arhivare fictivă"})
    assert archived.status_code == 200, archived.text
    rejected = await client.post(f"/api/ai-entry/proposals/{replacement.json()['id']}/confirm", headers=owner_auth,
                                 json={"note_type": "note", "content": "nu se persistă"})
    assert rejected.status_code == 409
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ClinicalNote)) == 0


@pytest.mark.asyncio
async def test_unsupported_source_and_non_clinical_role_have_no_clinical_effect(ai_client):
    client, sessions = ai_client
    owner = await register(client, "unsupported@example.com")
    owner_auth = auth(owner["access_token"])
    owner_user = (await client.get("/api/auth/me", headers=owner_auth)).json()
    patient_id = await patient(client, owner["access_token"])
    empty = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                              json={"source_kind": "text", "content": "   "})
    assert empty.status_code == 422
    unsupported = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                    json={"source_kind": "text", "content": "interpretează orice"})
    assert unsupported.status_code == 422
    created = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals",
                                headers=owner_auth, json={"source_kind": "text", "content": "note: valid"})
    assert created.status_code == 201
    dictation = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                  json={"source_kind": "dictation", "content": "finding: transcript demonstrativ"})
    assert dictation.status_code == 201 and dictation.json()["source"]["kind"] == "dictation"
    other_clinic = await register(client, "other-clinic@example.com", "Other fictional clinic")
    assert (await client.get(f"/api/ai-entry/patients/{patient_id}/proposals",
                             headers=auth(other_clinic["access_token"]))).status_code == 404
    assert (await client.post(f"/api/ai-entry/patients/{patient_id}/proposals",
                              headers=auth(other_clinic["access_token"]),
                              json={"source_kind": "text", "content": "note: cross clinic"})).status_code == 404
    assistant = await add_user(sessions, owner_user["clinic_id"], "assistant@example.com", "assistant")
    denied = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals",
                               headers=auth(create_access_token(assistant)),
                               json={"source_kind": "text", "content": "note: denied"})
    assert denied.status_code == 403


@pytest.mark.asyncio
async def test_provider_failure_does_not_save_a_proposal(ai_client, monkeypatch):
    client, sessions = ai_client
    owner = await register(client, "provider-failure@example.com")
    owner_auth = auth(owner["access_token"])
    patient_id = await patient(client, owner["access_token"])

    class BrokenProvider:
        def propose_clinical_entry(self, _request):
            raise RuntimeError("simulated failure")

    monkeypatch.setattr("app.ai_entry.router.get_ai_provider", lambda: BrokenProvider())
    response = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                 json={"source_kind": "text", "content": "note: fictional text"})
    assert response.status_code == 503
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AIEntryProposal)) == 0


@pytest.mark.asyncio
async def test_appointment_patient_is_revalidated_when_confirming(ai_client):
    client, sessions = ai_client
    owner = await register(client, "appointment-owner@example.com")
    owner_auth = auth(owner["access_token"])
    owner_user = (await client.get("/api/auth/me", headers=owner_auth)).json()
    patient_id = await patient(client, owner["access_token"])
    other_patient_id = await patient(client, owner["access_token"])
    async with sessions() as db:
        location = ClinicLocation(clinic_id=owner_user["clinic_id"], name="Fictiv")
        db.add(location)
        await db.flush()
        room = Room(clinic_id=owner_user["clinic_id"], location_id=location.id, name="Cabinet fictiv")
        db.add(room)
        await db.flush()
        appointment = Appointment(
            clinic_id=owner_user["clinic_id"], patient_id=patient_id, doctor_id=owner_user["id"],
            room_id=room.id, starts_at=datetime(2026, 12, 1, 10, tzinfo=UTC), duration_minutes=30,
            status="scheduled", appointment_type="Consultație fictivă",
        )
        db.add(appointment)
        await db.commit()
        appointment_id = str(appointment.id)
    created = await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=owner_auth,
                                json={"source_kind": "text", "appointment_id": appointment_id,
                                      "content": "note: text clinic fictiv"})
    assert created.status_code == 201, created.text
    assert created.json()["appointment_id"] == appointment_id
    async with sessions() as db:
        appointment = await db.get(Appointment, appointment_id)
        appointment.patient_id = other_patient_id
        await db.commit()
    rejected = await client.post(f"/api/ai-entry/proposals/{created.json()['id']}/confirm", headers=owner_auth,
                                 json={"note_type": "note", "content": "notă fictivă"})
    assert rejected.status_code == 422
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ClinicalNote)) == 0


async def setup(client, email):
    owner = await register(client, email, f"Clinic {email}")
    headers = auth(owner["access_token"])
    me = (await client.get("/api/auth/me", headers=headers)).json()
    return headers, me, await patient(client, owner["access_token"])


async def propose(client, headers, patient_id, **body):
    return await client.post(f"/api/ai-entry/patients/{patient_id}/proposals", headers=headers,
                             json={"source_kind": "text", "content": "note: text fictiv", **body})


CONFIRM = {"note_type": "note", "content": "text confirmat"}


async def note_count(sessions):
    async with sessions() as db:
        return await db.scalar(select(func.count()).select_from(ClinicalNote))


@pytest.mark.asyncio
@pytest.mark.parametrize("role,allowed", [
    ("clinic_manager", True), ("doctor", True), ("administrator", True),
    ("assistant", False), ("reception", False),
])
async def test_every_role_on_every_endpoint(ai_client, role, allowed):
    client, sessions = ai_client
    owner_auth, me, patient_id = await setup(client, "roles@example.com")
    foreign = (await propose(client, owner_auth, patient_id)).json()["id"]
    user = await add_user(sessions, me["clinic_id"], f"{role}-x@example.com", role)
    headers = auth(create_access_token(user))
    listed = await client.get(f"/api/ai-entry/patients/{patient_id}/proposals", headers=headers)
    created = await propose(client, headers, patient_id)
    assert (listed.status_code, created.status_code) == ((200, 201) if allowed else (403, 403))
    # another author's draft: no manager/admin exception
    for action, body in (("confirm", CONFIRM), ("discard", None)):
        denied = await client.post(f"/api/ai-entry/proposals/{foreign}/{action}", headers=headers, json=body)
        assert denied.status_code == (404 if allowed else 403)
    if allowed:
        own = created.json()["id"]
        assert (await client.post(f"/api/ai-entry/proposals/{own}/confirm", headers=headers,
                                  json=CONFIRM)).status_code == 200
    assert await note_count(sessions) == (1 if allowed else 0)


@pytest.mark.asyncio
async def test_other_clinic_and_anonymous_cannot_touch_proposal_or_references(ai_client):
    client, sessions = ai_client
    owner_auth, me, patient_id = await setup(client, "clinic-a@example.com")
    other_auth, _, other_patient = await setup(client, "clinic-b@example.com")
    proposal_id = (await propose(client, owner_auth, patient_id)).json()["id"]
    for action, body in (("confirm", CONFIRM), ("discard", None)):
        url = f"/api/ai-entry/proposals/{proposal_id}/{action}"
        assert (await client.post(url, headers=other_auth, json=body)).status_code == 404
        assert (await client.post(url, json=body)).status_code == 401
    async with sessions() as db:
        document = ClinicalDocument(
            clinic_id=me["clinic_id"], patient_id=patient_id, category="document",
            original_filename="fictiv.pdf", content_type="application/pdf", size_bytes=5, sha256="a" * 64,
            storage_key=uuid4().hex, uploaded_by_id=me["id"], status="active",
        )
        db.add(document)
        await db.commit()
    stolen = await propose(client, other_auth, other_patient, source_kind="document", document_id=str(document.id))
    assert stolen.status_code == 404
    mixed = await propose(client, owner_auth, patient_id, document_id=str(document.id))
    assert mixed.status_code == 422
    missing = await propose(client, owner_auth, patient_id, source_kind="document")
    assert missing.status_code == 422
    no_excerpt = await propose(client, owner_auth, patient_id, source_kind="document",
                               document_id=str(document.id), content="")
    assert no_excerpt.status_code == 422
    assert await note_count(sessions) == 0


@pytest.mark.asyncio
async def test_proposal_states_discard_and_confirm_are_final_and_have_no_clinical_effect_before_confirm(ai_client):
    client, sessions = ai_client
    headers, _, patient_id = await setup(client, "states@example.com")
    first = (await propose(client, headers, patient_id)).json()["id"]
    assert await note_count(sessions) == 0
    for _ in range(2):
        discarded = await client.post(f"/api/ai-entry/proposals/{first}/discard", headers=headers)
        assert discarded.status_code == 200 and discarded.json()["status"] == "discarded"
    assert (await client.post(f"/api/ai-entry/proposals/{first}/confirm", headers=headers,
                              json=CONFIRM)).status_code == 409
    assert await note_count(sessions) == 0
    second = (await propose(client, headers, patient_id)).json()["id"]
    for bad in ({"note_type": "note", "content": "  "}, {"note_type": "x", "content": "a"},
                {**CONFIRM, "status": "finalized"}, None):
        assert (await client.post(f"/api/ai-entry/proposals/{second}/confirm", headers=headers,
                                  json=bad)).status_code == 422
    note = (await client.post(f"/api/ai-entry/proposals/{second}/confirm", headers=headers, json=CONFIRM)).json()
    assert (await client.post(f"/api/ai-entry/proposals/{second}/discard", headers=headers)).status_code == 409
    # history is kept through the normal T05 lifecycle
    finalized = await client.post(f"/api/clinical-notes/{note['note_id']}/finalize", headers=headers, json={})
    assert finalized.status_code == 200, finalized.text
    repeated = await client.post(f"/api/ai-entry/proposals/{second}/confirm", headers=headers,
                                 json={"note_type": "note", "content": "suprascriere"})
    assert repeated.json()["note"]["status"] == "finalized"
    assert repeated.json()["note"]["content"] == CONFIRM["content"]
    listed = (await client.get(f"/api/ai-entry/patients/{patient_id}/proposals", headers=headers)).json()
    assert {row["status"] for row in listed} == {"discarded", "confirmed"}
    assert await note_count(sessions) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("result", [
    None,
    {"mode": "real", "source": {"kind": "text"}, "proposal": {"note_type": "note", "content": "x"}},
    {"source": {"kind": "text"}, "proposal": {"note_type": "prescription", "content": "x"}},
    {"source": {"kind": "text"}, "proposal": {"note_type": "note", "content": "x", "clinic_id": "x"}},
    {"source": {"kind": "text"}, "proposal": {"note_type": "note", "content": "x" * 5001}},
])
async def test_malformed_provider_output_is_rejected(ai_client, monkeypatch, result):
    client, sessions = ai_client
    headers, _, patient_id = await setup(client, "malformed@example.com")

    class Provider:
        def propose_clinical_entry(self, _request):
            return result

    monkeypatch.setattr("app.ai_entry.router.get_ai_provider", Provider)
    assert (await propose(client, headers, patient_id)).status_code == 503
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AIEntryProposal)) == 0


@pytest.mark.asyncio
async def test_lost_confirmation_race_returns_the_existing_draft(ai_client, monkeypatch):
    from app.ai_entry import router as module

    client, sessions = ai_client
    headers, me, patient_id = await setup(client, "race@example.com")
    proposal_id = (await propose(client, headers, patient_id)).json()["id"]
    original = module._validate_refs

    async def competitor_wins(*args, **kwargs):
        outcome = await original(*args, **kwargs)
        async with sessions() as db:
            row = await db.scalar(select(AIEntryProposal))
            row.status = "confirmed"
            db.add(ClinicalNote(
                clinic_id=row.clinic_id, patient_id=row.patient_id, author_id=row.author_id,
                note_type="note", content="castigator", status="draft", source_ai_entry_id=row.id,
            ))
            await db.commit()
        return outcome

    monkeypatch.setattr(module, "_validate_refs", competitor_wins)
    response = await client.post(f"/api/ai-entry/proposals/{proposal_id}/confirm", headers=headers, json=CONFIRM)
    assert response.status_code == 200, response.text
    assert response.json()["note"]["content"] == "castigator"
    assert await note_count(sessions) == 1
