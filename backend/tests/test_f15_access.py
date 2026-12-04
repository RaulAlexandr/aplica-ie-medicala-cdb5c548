"""F15: per-person access toggles on SQLite. Toggles only restrict what the role already allows."""

from datetime import timedelta
from decimal import Decimal
from urllib.parse import parse_qs, urlparse
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import hash_password
from app.database import (
    Appointment,
    AuditEvent,
    Base,
    PatientRevision,
    PerformedProcedure,
    PerformedProcedureRevision,
    ProcedureCatalog,
    Room,
    StaffAccessOverride,
    User,
    get_db,
    utcnow,
)
from app.locations.models import ClinicLocation
from app.main import app

PASSWORD = "correct horse battery staple"
MEDICAL = {"medical_alerts", "patient_medical", "procedure_details"}
MANAGEMENT_ONLY = {"reports", "estimates", "manager_assistant", "comms", "access_log", "automations", "import_export"}
COMMON = {"patients", "appointments", "procedures", "team", "equipment", "inventory", "materials", "cabinet_ready", "clinical_record"}
EXPECTED_DOMAINS = {
    "reception": COMMON | {"waitlist", "finance", "portal_requests"},
    "assistant": COMMON | {"waitlist", "sterilization"},
    "doctor": COMMON | {"sterilization", "feedback", "odontogram", "periodontal", "treatment_plans", "documents"},
}
ALL_DOMAINS = set().union(*EXPECTED_DOMAINS.values()) | MANAGEMENT_ONLY


@pytest.fixture
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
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


async def login(client, email):
    response = await client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


async def member(client, manager, role):
    email = f"{role}-{uuid4().hex[:8]}@example.com"
    invitation = await client.post("/api/staff/invitations", headers=manager, json={"email": email, "full_name": f"Membru {role}", "role": role})
    assert invitation.status_code == 201, invitation.text
    token = parse_qs(urlparse(invitation.json()["invitation_url"]).query)["token"][0]
    accepted = await client.post("/api/staff/invitations/accept", params={"token": token}, json={"password": PASSWORD})
    assert accepted.status_code == 200, accepted.text
    return {"id": accepted.json()["id"], "auth": await login(client, email)}


async def clinic(client, sessions):
    email = f"m-{uuid4().hex[:8]}@example.com"
    registered = await client.post("/api/auth/register", json={"clinic_name": "Clinica fictivă F15", "full_name": "Manager Fictiv", "email": email, "password": PASSWORD})
    assert registered.status_code == 201, registered.text
    manager = {"Authorization": f"Bearer {registered.json()['access_token']}"}
    me = (await client.get("/api/auth/me", headers=manager)).json()
    admin_email = f"a-{uuid4().hex[:8]}@example.com"
    async with sessions() as session:
        admin = User(clinic_id=UUID(me["clinic_id"]), email=admin_email, password_hash=hash_password(PASSWORD), full_name="Admin Fictiv", role="administrator")
        session.add(admin)
        await session.commit()
    patient = await client.post("/api/patients", headers=manager, json={
        "first_name": "Ana", "last_name": "Fictivă", "allergies": "Penicilină", "medical_alerts": "Anticoagulant",
        "medications": "Medicament fictiv", "chronic_diseases": "Boală fictivă", "notes": "Notă fictivă"})
    assert patient.status_code == 201, patient.text
    plain = await client.post("/api/patients", headers=manager, json={"first_name": "Ion", "last_name": "Fărăalerte"})
    ctx = {"manager": manager, "manager_id": me["id"], "clinic_id": me["clinic_id"], "admin_id": str(admin.id),
           "patient": patient.json()["id"], "plain": plain.json()["id"]}
    for role in ("doctor", "assistant", "reception"):
        ctx[role] = await member(client, manager, role)
    return ctx


def url(ctx, staff_id):
    return f"/api/staff/members/{staff_id}/access"


async def put_access(client, ctx, role, domains=None, medical=None):
    body = {"domains": domains or {}, "medical": medical or {}}
    response = await client.put(url(ctx, ctx[role]["id"]), headers=ctx["manager"], json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def add_procedure(sessions, ctx):
    clinic_id, patient_id, doctor_id = UUID(ctx["clinic_id"]), UUID(ctx["patient"]), UUID(ctx["doctor"]["id"])
    async with sessions() as session:
        location_id = await session.scalar(select(ClinicLocation.id).where(ClinicLocation.clinic_id == clinic_id))
        room = Room(clinic_id=clinic_id, location_id=location_id, name=f"Cabinet {uuid4().hex[:4]}")
        catalog = ProcedureCatalog(clinic_id=clinic_id, code="F15", code_lower="f15", name="Obturație fictivă",
                                   default_duration_minutes=30, base_price=Decimal("100"))
        session.add_all([room, catalog])
        await session.flush()
        appointment = Appointment(clinic_id=clinic_id, patient_id=patient_id, doctor_id=doctor_id, room_id=room.id,
                                  starts_at=utcnow() - timedelta(hours=1), duration_minutes=30, appointment_type="Consult", status="in_progress")
        session.add(appointment)
        await session.flush()
        procedure = PerformedProcedure(clinic_id=clinic_id, appointment_id=appointment.id, patient_id=patient_id,
                                       procedure_catalog_id=catalog.id, executed_by_id=doctor_id, procedure_code="F15",
                                       procedure_name="Obturație fictivă", procedure_base_price=Decimal("100"),
                                       procedure_default_duration=30, tooth_fdi="16", tooth_surface="occlusal",
                                       notes="Notă manoperă fictivă", status="completed")
        session.add(procedure)
        await session.flush()
        session.add(PerformedProcedureRevision(clinic_id=clinic_id, performed_procedure_id=procedure.id, actor_id=doctor_id,
                                               field="notes", previous_value=None, new_value="Notă manoperă fictivă"))
        await session.commit()
        return str(appointment.id), str(procedure.id)


# ---- defaults, shape and /auth/me ----

@pytest.mark.parametrize("role", ["doctor", "assistant", "reception"])
async def test_default_matrix_is_all_on_and_limited_to_role_domains(env, role):
    client, sessions = env
    ctx = await clinic(client, sessions)
    response = await client.get(url(ctx, ctx[role]["id"]), headers=ctx["manager"])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["staff_id"] == ctx[role]["id"] and body["role"] == role and body["editable"] is True
    assert set(body["domains"]) == EXPECTED_DOMAINS[role] and all(body["domains"].values())
    assert set(body["medical"]) == MEDICAL and all(body["medical"].values())
    assert body["locked"] == (["medical_alerts"] if role == "doctor" else [])
    me = (await client.get("/api/auth/me", headers=ctx[role]["auth"])).json()
    assert me["access"] == {"domains": body["domains"], "medical": body["medical"]}


async def test_manager_admin_and_self_are_not_editable(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    for target in (ctx["manager_id"], ctx["admin_id"]):
        body = (await client.get(url(ctx, target), headers=ctx["manager"])).json()
        assert body["editable"] is False
        assert set(body["domains"]) == ALL_DOMAINS and all(body["domains"].values()) and all(body["medical"].values())
        denied = await client.put(url(ctx, target), headers=ctx["manager"], json={"domains": {"patients": False}})
        assert denied.status_code == 403
    me = (await client.get("/api/auth/me", headers=ctx["manager"])).json()
    assert set(me["access"]["domains"]) == ALL_DOMAINS and all(me["access"]["domains"].values()) and all(me["access"]["medical"].values())


async def test_put_returns_matrix_and_me_reflects_effective_values(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    body = await put_access(client, ctx, "reception", domains={"finance": False}, medical={"patient_medical": False})
    assert body["domains"]["finance"] is False and body["domains"]["patients"] is True
    assert body["medical"] == {"medical_alerts": True, "patient_medical": False, "procedure_details": True}
    me = (await client.get("/api/auth/me", headers=ctx["reception"]["auth"])).json()
    assert me["access"]["domains"]["finance"] is False and me["access"]["medical"]["patient_medical"] is False
    body = await put_access(client, ctx, "reception", domains={"finance": True})
    assert body["domains"]["finance"] is True and body["medical"]["patient_medical"] is False
    async with sessions() as session:
        rows = (await session.scalars(select(StaffAccessOverride))).all()
    assert [(row.key, row.allowed) for row in rows] == [("patient_medical", False)]


# ---- edit permissions and validation ----

@pytest.mark.parametrize("body", [
    {"domains": {"unknown_key": False}},
    {"medical": {"unknown_key": False}},
    {"domains": {"reports": False}},          # management-only domain, outside the reception role
    {"domains": {"odontogram": False}},       # doctor-only domain
    {"domains": {"setup": False}},
    {"domains": {"staff": False}},
    {"domains": {"patient_medical": False}},  # medical key in the wrong group
    {"other": {}},
    {"domains": {"patients": "nu"}},
])
async def test_put_rejects_keys_outside_contract_or_role(env, body):
    client, sessions = env
    ctx = await clinic(client, sessions)
    response = await client.put(url(ctx, ctx["reception"]["id"]), headers=ctx["manager"], json=body)
    assert response.status_code == 422, response.text


@pytest.mark.parametrize("value", [False, True])
async def test_doctor_medical_alerts_is_locked(env, value):
    client, sessions = env
    ctx = await clinic(client, sessions)
    response = await client.put(url(ctx, ctx["doctor"]["id"]), headers=ctx["manager"], json={"medical": {"medical_alerts": value}})
    assert response.status_code == 422
    async with sessions() as session:
        assert (await session.scalars(select(StaffAccessOverride))).all() == []
    # a stray row (e.g. written before the role changed) never switches it off
    async with sessions() as session:
        session.add(StaffAccessOverride(clinic_id=UUID(ctx["clinic_id"]), user_id=UUID(ctx["doctor"]["id"]), key="medical_alerts", allowed=False))
        await session.commit()
    me = (await client.get("/api/auth/me", headers=ctx["doctor"]["auth"])).json()
    assert me["access"]["medical"]["medical_alerts"] is True
    patient = (await client.get(f"/api/patients/{ctx['patient']}", headers=ctx["doctor"]["auth"])).json()
    assert patient["allergies"] == "Penicilină"


@pytest.mark.parametrize("role", ["doctor", "assistant", "reception"])
async def test_only_managers_read_or_edit_access(env, role):
    client, sessions = env
    ctx = await clinic(client, sessions)
    target = ctx["reception"]["id"]
    assert (await client.get(url(ctx, target), headers=ctx[role]["auth"])).status_code == 403
    assert (await client.put(url(ctx, target), headers=ctx[role]["auth"], json={"domains": {"patients": False}})).status_code == 403
    assert (await client.put(url(ctx, ctx[role]["id"]), headers=ctx[role]["auth"], json={"domains": {"patients": False}})).status_code == 403


async def test_administrator_can_edit(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    async with sessions() as session:
        admin = await session.get(User, UUID(ctx["admin_id"]))
    admin_auth = await login(client, admin.email)
    response = await client.put(url(ctx, ctx["reception"]["id"]), headers=admin_auth, json={"domains": {"finance": False}})
    assert response.status_code == 200 and response.json()["domains"]["finance"] is False
    assert (await client.put(url(ctx, ctx["admin_id"]), headers=admin_auth, json={"domains": {"finance": False}})).status_code == 403


async def test_other_clinic_and_missing_member_are_404(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    other = await clinic(client, sessions)
    for staff_id in (other["reception"]["id"], str(uuid4())):
        assert (await client.get(url(ctx, staff_id), headers=ctx["manager"])).status_code == 404
        assert (await client.put(url(ctx, staff_id), headers=ctx["manager"], json={"domains": {"patients": False}})).status_code == 404
    other_view = await client.get(url(other, other["reception"]["id"]), headers=other["manager"])
    assert all(other_view.json()["domains"].values())


async def test_changes_are_audited_with_actor_target_key_old_and_new(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await put_access(client, ctx, "reception", domains={"finance": False, "patients": True}, medical={"procedure_details": False})
    await put_access(client, ctx, "reception", domains={"finance": True})
    async with sessions() as session:
        events = (await session.scalars(select(AuditEvent).where(AuditEvent.entity_type == "staff_access").order_by(AuditEvent.occurred_at, AuditEvent.action))).all()
    assert {(e.actor_id, e.entity_id, e.action) for e in events} == {
        (UUID(ctx["manager_id"]), UUID(ctx["reception"]["id"]), "finance:on>off"),
        (UUID(ctx["manager_id"]), UUID(ctx["reception"]["id"]), "procedure_details:on>off"),
        (UUID(ctx["manager_id"]), UUID(ctx["reception"]["id"]), "finance:off>on"),
    }
    assert len(events) == 3  # unchanged keys (patients already on) are not audited
    assert all(e.clinic_id == UUID(ctx["clinic_id"]) for e in events)


# ---- server effect: domains ----

DOMAIN_ROUTES = [
    ("patients", "reception", "/api/patients"),
    ("appointments", "reception", "/api/appointments"),
    ("procedures", "assistant", "/api/procedures"),
    ("waitlist", "reception", "/api/waitlist/entries"),
    ("team", "assistant", "/api/team/members"),
    ("equipment", "reception", "/api/equipment"),
    ("inventory", "assistant", "/api/inventory"),
    ("materials", "assistant", "/api/materials/requirements"),
    ("cabinet_ready", "reception", "/api/cabinet-ready/board"),
    ("sterilization", "assistant", "/api/sterilization/packs"),
    ("finance", "reception", "/api/finance/daily"),
    ("portal_requests", "reception", "/api/portal-staff/reschedule-requests"),
    ("feedback", "doctor", "/api/feedback"),
    ("clinical_record", "reception", "/api/clinical-notes/patients/{patient}/timeline"),
    ("odontogram", "doctor", "/api/odontogram/patients/{patient}"),
    ("periodontal", "doctor", "/api/periodontal/patients/{patient}/assessments"),
    ("treatment_plans", "doctor", "/api/treatment-plans/patients/{patient}"),
    ("documents", "doctor", "/api/documents/patients/{patient}"),
]


def test_every_toggleable_domain_has_a_route_test():
    assert {key for key, _, _ in DOMAIN_ROUTES} == ALL_DOMAINS - MANAGEMENT_ONLY


@pytest.mark.parametrize(("key", "role", "path"), DOMAIN_ROUTES, ids=[item[0] for item in DOMAIN_ROUTES])
async def test_domain_off_returns_403_only_for_that_person(env, key, role, path):
    client, sessions = env
    ctx = await clinic(client, sessions)
    path = path.format(patient=ctx["patient"])
    before = await client.get(path, headers=ctx[role]["auth"])
    assert before.status_code != 403, before.text
    await put_access(client, ctx, role, domains={key: False})
    after = await client.get(path, headers=ctx[role]["auth"])
    assert after.status_code == 403, after.text
    assert (await client.get(path, headers=ctx["manager"])).status_code != 403
    await put_access(client, ctx, role, domains={key: True})
    assert (await client.get(path, headers=ctx[role]["auth"])).status_code == before.status_code


async def test_domain_off_blocks_writes_too(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await put_access(client, ctx, "reception", domains={"patients": False})
    created = await client.post("/api/patients", headers=ctx["reception"]["auth"], json={"first_name": "X", "last_name": "Y"})
    assert created.status_code == 403
    assert (await client.get(f"/api/patients/{ctx['patient']}", headers=ctx["reception"]["auth"])).status_code == 403


async def test_unauthenticated_still_401_on_gated_routes(env):
    client, _ = env
    assert (await client.get("/api/patients")).status_code == 401


# ---- server effect: medical fields ----

PATIENT_MEDICAL_FIELDS = {"medications", "chronic_diseases", "pregnancy_status", "smoking_status", "previous_surgeries", "relevant_medical_conditions", "notes"}


async def patient_views(client, ctx, role, patient_id):
    auth = ctx[role]["auth"]
    detail = (await client.get(f"/api/patients/{patient_id}", headers=auth)).json()
    listing = [p for p in (await client.get("/api/patients", headers=auth)).json() if p["id"] == patient_id]
    search = [p for p in (await client.get("/api/patients", headers=auth, params={"search": "Fict"})).json() if p["id"] == patient_id]
    return [detail, *listing, *search]


@pytest.mark.parametrize("role", ["assistant", "reception", "doctor"])
async def test_patient_fields_default_on_with_alert_flag(env, role):
    client, sessions = env
    ctx = await clinic(client, sessions)
    views = await patient_views(client, ctx, role, ctx["patient"])
    assert len(views) == 3
    for view in views:
        assert view["allergies"] == "Penicilină" and view["medications"] == "Medicament fictiv" and view["has_medical_alerts"] is True
    plain = (await client.get(f"/api/patients/{ctx['plain']}", headers=ctx[role]["auth"])).json()
    assert plain["has_medical_alerts"] is False


@pytest.mark.parametrize("role", ["assistant", "reception"])
async def test_medical_alerts_off_nulls_alert_fields_but_keeps_flag(env, role):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await put_access(client, ctx, role, medical={"medical_alerts": False})
    for view in await patient_views(client, ctx, role, ctx["patient"]):
        assert view["allergies"] is None and view["medical_alerts"] is None and view["has_medical_alerts"] is True
        assert view["medications"] == "Medicament fictiv"
    plain = (await client.get(f"/api/patients/{ctx['plain']}", headers=ctx[role]["auth"])).json()
    assert plain["has_medical_alerts"] is False
    manager_view = (await client.get(f"/api/patients/{ctx['patient']}", headers=ctx["manager"])).json()
    assert manager_view["allergies"] == "Penicilină"


@pytest.mark.parametrize("role", ["assistant", "reception", "doctor"])
async def test_patient_medical_off_nulls_other_clinical_fields(env, role):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await put_access(client, ctx, role, medical={"patient_medical": False})
    for view in await patient_views(client, ctx, role, ctx["patient"]):
        assert all(view[field] is None for field in PATIENT_MEDICAL_FIELDS)
        assert view["allergies"] == "Penicilină" and view["has_medical_alerts"] is True
        assert view["first_name"] == "Ana"


async def test_doctor_patient_write_response_and_history_are_masked(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await put_access(client, ctx, "doctor", medical={"patient_medical": False})
    auth = ctx["doctor"]["auth"]
    patched = await client.patch(f"/api/patients/{ctx['patient']}", headers=auth, json={"phone": "0700000000"})
    assert patched.status_code == 200 and patched.json()["medications"] is None and patched.json()["phone"] == "0700000000"
    async with sessions() as session:
        session.add(PatientRevision(clinic_id=UUID(ctx["clinic_id"]), patient_id=UUID(ctx["patient"]), actor_id=UUID(ctx["manager_id"]),
                                    field="medications", previous_value="Vechi fictiv", new_value="Nou fictiv"))
        session.add(PatientRevision(clinic_id=UUID(ctx["clinic_id"]), patient_id=UUID(ctx["patient"]), actor_id=UUID(ctx["manager_id"]),
                                    field="allergies", previous_value="Polen", new_value="Penicilină"))
        await session.commit()
    history = {row["field"]: row for row in (await client.get(f"/api/patients/{ctx['patient']}/history", headers=auth)).json()}
    assert history["medications"]["previous_value"] is None and history["medications"]["new_value"] is None
    assert history["allergies"]["new_value"] == "Penicilină"
    assert history["phone"]["new_value"] == "0700000000"


async def test_patient_record_masks_patient_and_procedure_fields(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await add_procedure(sessions, ctx)
    path = f"/api/clinical-notes/patients/{ctx['patient']}/record"
    auth = ctx["doctor"]["auth"]
    record = (await client.get(path, headers=auth)).json()
    assert record["patient"]["medications"] == "Medicament fictiv" and record["patient"]["has_medical_alerts"] is True
    assert record["performed_procedures"][0]["tooth_fdi"] == "16"
    await put_access(client, ctx, "doctor", medical={"patient_medical": False, "procedure_details": False})
    record = (await client.get(path, headers=auth)).json()
    assert record["patient"]["medications"] is None and record["patient"]["allergies"] == "Penicilină"
    assert record["patient"]["has_medical_alerts"] is True
    procedure = record["performed_procedures"][0]
    assert procedure["tooth_fdi"] is None and procedure["tooth_surface"] is None and procedure["procedure_name"] == "Obturație fictivă"


@pytest.mark.parametrize("role", ["assistant", "reception", "doctor"])
async def test_procedure_details_off_masks_every_procedure_view(env, role):
    client, sessions = env
    ctx = await clinic(client, sessions)
    appointment_id, procedure_id = await add_procedure(sessions, ctx)
    auth = ctx[role]["auth"]

    async def views():
        detail = (await client.get(f"/api/performed-procedures/{procedure_id}", headers=auth)).json()
        listing = (await client.get("/api/performed-procedures", headers=auth, params={"patient_id": ctx["patient"]})).json()
        summary = (await client.get(f"/api/performed-procedures/visit/{appointment_id}/summary", headers=auth)).json()
        return [detail, *listing, *summary["performed_procedures"]]

    before = await views()
    assert len(before) == 3 and all(v["tooth_fdi"] == "16" and v["notes"] == "Notă manoperă fictivă" for v in before)
    await put_access(client, ctx, role, medical={"procedure_details": False})
    for view in await views():
        assert view["tooth_fdi"] is None and view["tooth_surface"] is None and view["notes"] is None
        assert view["procedure_name"] == "Obturație fictivă" and view["status"] == "completed"
    if role == "doctor":
        revisions = (await client.get(f"/api/performed-procedures/{procedure_id}/revisions", headers=auth)).json()
        assert revisions[0]["field"] == "notes" and revisions[0]["new_value"] is None


async def test_masking_does_not_leak_between_users(env):
    client, sessions = env
    ctx = await clinic(client, sessions)
    await put_access(client, ctx, "reception", medical={"medical_alerts": False})
    assert (await client.get(f"/api/patients/{ctx['patient']}", headers=ctx["reception"]["auth"])).json()["allergies"] is None
    assert (await client.get(f"/api/patients/{ctx['patient']}", headers=ctx["assistant"]["auth"])).json()["allergies"] == "Penicilină"
    assert (await client.get(f"/api/patients/{ctx['patient']}", headers=ctx["reception"]["auth"])).json()["allergies"] is None
