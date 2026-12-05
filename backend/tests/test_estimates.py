from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from jose import jwt
from sqlalchemy import event
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import hash_password
from app.config import settings
from app.database import (
    Appointment,
    Base,
    Clinic,
    Patient,
    PerformedProcedure,
    ProcedureCatalog,
    ProcedureExecutionSegment,
    Room,
    TreatmentPlan,
    TreatmentPlanItem,
    TreatmentPlanStage,
    User,
    get_db,
)
from app.estimates.statistics import summarize
from app.locations.models import ClinicLocation
from app.main import app


@pytest.fixture
async def estimate_env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        async with sessions() as session:
            clinic = Clinic(name="Estimates", timezone="Europe/Bucharest")
            session.add(clinic)
            await session.flush()
            location = ClinicLocation(clinic_id=clinic.id, name="Principal")
            session.add(location)
            await session.flush()
            manager = User(clinic_id=clinic.id, full_name="Manager", email="manager@estimates.test",
                           password_hash=hash_password("password-123456"), role="clinic_manager", is_active=True)
            reception = User(clinic_id=clinic.id, full_name="Reception", email="reception@estimates.test",
                             password_hash=hash_password("password-123456"), role="reception", is_active=True)
            doctor = User(clinic_id=clinic.id, full_name="Doctor", email="doctor@estimates.test",
                          password_hash=hash_password("password-123456"), role="doctor", is_active=True)
            administrator = User(clinic_id=clinic.id, full_name="Administrator", email="admin@estimates.test",
                                 password_hash=hash_password("password-123456"), role="administrator", is_active=True)
            room = Room(clinic_id=clinic.id, location_id=location.id, name="Room", is_active=True)
            patient = Patient(clinic_id=clinic.id, first_name="Test", last_name="Patient")
            service = ProcedureCatalog(clinic_id=clinic.id, code="T30", code_lower="t30", name="Test service",
                                       default_duration_minutes=5, base_price=100)
            session.add_all([manager, reception, doctor, administrator, room, patient, service])
            await session.commit()
            ids = {key: row.id for key, row in {"clinic": clinic, "manager": manager,
                    "reception": reception, "doctor": doctor, "administrator": administrator,
                    "room": room, "patient": patient,
                    "service": service}.items()}
        yield client, sessions, ids
    app.dependency_overrides.clear()
    await engine.dispose()


def token(ids, role):
    return {"Authorization": "Bearer " + jwt.encode({"sub": str(ids[role]), "clinic_id": str(ids["clinic"]),
            "role": role, "exp": datetime.now(UTC).timestamp() + 3600}, settings.jwt_secret, algorithm="HS256")}


def test_cold_start_is_missing_not_zero():
    result = summarize([], unit="secunde", minimum=3)
    assert result == {"n": 0, "estimate": None, "unit": "secunde", "state": "insufficient_data"}


def test_median_and_temporal_error_use_prior_observations_only():
    result = summarize([60, 300, 90, 120], unit="secunde", minimum=3, baseline=[100, 100, 100, 100])
    assert result["estimate"] == 105
    assert result["n"] == 4
    assert result["evaluation"] == {"n": 1, "mae": 30.0, "baseline_mae": 20.0}


@pytest.mark.asyncio
async def test_estimate_routes_require_manager_and_materials_are_labeled_t18(estimate_env):
    client, _, ids = estimate_env
    denied = await client.get("/api/estimates/durations", headers=token(ids, "reception"))
    assert denied.status_code == 403
    doctor_denied = await client.get("/api/estimates/durations", headers=token(ids, "doctor"))
    assert doctor_denied.status_code == 403
    response = await client.get("/api/estimates/durations", headers=token(ids, "manager"))
    assert response.status_code == 200
    assert response.json()["cohorts"] == []
    admin_response = await client.get("/api/estimates/delays", headers=token(ids, "administrator"))
    assert admin_response.status_code == 200
    materials = await client.get("/api/estimates/materials?horizon_days=7", headers=token(ids, "manager"))
    assert materials.status_code == 200
    assert materials.json()["estimated_not_actual"] is True
    assert "Determinist T18" in materials.json()["method"]


@pytest.mark.asyncio
async def test_foreign_clinic_filter_ids_are_not_disclosed(estimate_env):
    client, sessions, ids = estimate_env
    async with sessions() as session:
        foreign = Clinic(name="Foreign Estimates")
        session.add(foreign)
        await session.flush()
        doctor = User(clinic_id=foreign.id, full_name="Foreign Doctor", email="foreign-doctor@estimates.test",
            password_hash="unused", role="doctor", is_active=True)
        service = ProcedureCatalog(clinic_id=foreign.id, code="FOREIGN", code_lower="foreign", name="Foreign service",
            default_duration_minutes=5, base_price=1)
        session.add_all([doctor, service])
        await session.commit()
        foreign_doctor_id, foreign_service_id = doctor.id, service.id
    headers = token(ids, "manager")
    doctor_result = await client.get(f"/api/estimates/delays?doctor_id={foreign_doctor_id}", headers=headers)
    service_result = await client.get(f"/api/estimates/durations?procedure_catalog_id={foreign_service_id}", headers=headers)
    assert doctor_result.status_code == service_result.status_code == 404


@pytest.mark.asyncio
async def test_duration_cohort_excludes_manual_and_pauses_and_delay_uses_first_run(estimate_env):
    client, sessions, ids = estimate_env
    scheduled = datetime(2026, 11, 20, 8, tzinfo=UTC)
    async with sessions() as session:
        for index, seconds in enumerate((100, 200, 300, 900)):
            appointment = Appointment(clinic_id=ids["clinic"], patient_id=ids["patient"],
                doctor_id=ids["doctor"], room_id=ids["room"], starts_at=scheduled + timedelta(days=index),
                duration_minutes=30, status="completed", appointment_type="T30")
            session.add(appointment)
            await session.flush()
            procedure = PerformedProcedure(clinic_id=ids["clinic"], appointment_id=appointment.id,
                patient_id=ids["patient"], procedure_catalog_id=ids["service"], executed_by_id=ids["doctor"],
                procedure_code="T30", procedure_name="Test service", procedure_base_price=100,
                procedure_default_duration=5, status="completed",
                notes="Manual duration override: 900" if index == 3 else None)
            session.add(procedure)
            await session.flush()
            if index < 3:
                session.add_all([
                    ProcedureExecutionSegment(performed_procedure_id=procedure.id, segment_type="run",
                        started_at=appointment.starts_at + timedelta(minutes=2),
                        ended_at=appointment.starts_at + timedelta(minutes=2, seconds=seconds), duration_seconds=seconds),
                    ProcedureExecutionSegment(performed_procedure_id=procedure.id, segment_type="pause",
                        started_at=appointment.starts_at + timedelta(minutes=1),
                        ended_at=appointment.starts_at + timedelta(minutes=1, seconds=50), duration_seconds=50),
                ])
        cancelled = Appointment(clinic_id=ids["clinic"], patient_id=ids["patient"],
            doctor_id=ids["doctor"], room_id=ids["room"], starts_at=scheduled + timedelta(days=2, hours=1),
            duration_minutes=30, status="cancelled", appointment_type="T30")
        session.add(cancelled)
        await session.flush()
        cancelled_procedure = PerformedProcedure(clinic_id=ids["clinic"], appointment_id=cancelled.id,
            patient_id=ids["patient"], procedure_catalog_id=ids["service"], executed_by_id=ids["doctor"],
            procedure_code="T30", procedure_name="Test service", procedure_base_price=100,
            procedure_default_duration=5, status="completed")
        session.add(cancelled_procedure)
        await session.flush()
        session.add(ProcedureExecutionSegment(performed_procedure_id=cancelled_procedure.id, segment_type="run",
            started_at=cancelled.starts_at, ended_at=cancelled.starts_at + timedelta(seconds=50), duration_seconds=50))
        await session.commit()
    headers = token(ids, "manager")
    selects = []
    engine = sessions.kw["bind"].sync_engine
    def count_selects(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            selects.append(statement)
    event.listen(engine, "before_cursor_execute", count_selects)
    duration = await client.get("/api/estimates/durations?from_date=2026-11-20&to_date=2026-11-23", headers=headers)
    event.remove(engine, "before_cursor_execute", count_selects)
    assert duration.status_code == 200
    assert len(selects) <= 8
    cohort = duration.json()["cohorts"][0]
    assert cohort["n"] == 3
    assert cohort["estimate"] == 200
    assert cohort["evaluation"] == {"n": 0, "mae": None, "baseline_mae": None}
    delay = await client.get("/api/estimates/delays?from_date=2026-11-20&to_date=2026-11-23", headers=headers)
    assert delay.status_code == 200
    assert delay.json()["n"] == 3
    assert delay.json()["estimate"] == 120
    assert "nu este întârzierea sosirii" in delay.json()["definition"]


@pytest.mark.asyncio
async def test_duration_excludes_procedure_with_open_run_segment(estimate_env):
    client, sessions, ids = estimate_env
    scheduled = datetime(2026, 11, 20, 8, tzinfo=UTC)
    async with sessions() as session:
        appointment = Appointment(clinic_id=ids["clinic"], patient_id=ids["patient"],
            doctor_id=ids["doctor"], room_id=ids["room"], starts_at=scheduled,
            duration_minutes=30, status="completed", appointment_type="T30")
        session.add(appointment)
        await session.flush()
        procedure = PerformedProcedure(clinic_id=ids["clinic"], appointment_id=appointment.id,
            patient_id=ids["patient"], procedure_catalog_id=ids["service"], executed_by_id=ids["doctor"],
            procedure_code="T30", procedure_name="Test service", procedure_base_price=100,
            procedure_default_duration=5, status="completed")
        session.add(procedure)
        await session.flush()
        session.add_all([
            ProcedureExecutionSegment(performed_procedure_id=procedure.id, segment_type="run",
                started_at=scheduled, ended_at=scheduled + timedelta(seconds=120), duration_seconds=120),
            ProcedureExecutionSegment(performed_procedure_id=procedure.id, segment_type="run",
                started_at=scheduled + timedelta(minutes=3), ended_at=None, duration_seconds=None),
        ])
        await session.commit()
    response = await client.get("/api/estimates/durations?from_date=2026-11-20&to_date=2026-11-20",
                                headers=token(ids, "manager"))
    assert response.status_code == 200
    assert response.json()["cohorts"] == []


@pytest.mark.asyncio
async def test_material_requirement_reuses_t18_recipe_unit_and_stock(estimate_env):
    client, sessions, ids = estimate_env
    headers = token(ids, "manager")
    item = await client.post("/api/inventory/items", headers=headers,
        json={"name": "Material fictiv", "unit": "ml", "minimum_quantity": "0"})
    location = await client.post("/api/inventory/locations", headers=headers, json={"name": "Depozit fictiv"})
    assert item.status_code == location.status_code == 201
    lot = await client.post("/api/inventory/lots", headers=headers,
        json={"item_id": item.json()["id"], "code": "LOT-T30", "expires_on": "2027-01-01"})
    receipt = await client.post("/api/inventory/movements/receipt", headers=headers, json={
        "item_id": item.json()["id"], "lot_id": lot.json()["id"], "location_id": location.json()["id"],
        "quantity": "20", "client_request_id": str(uuid4()),
    })
    assert lot.status_code == receipt.status_code == 201
    recipe = await client.put(f"/api/materials/recipes/{ids['service']}", headers=headers, json={
        "expected_version": 0, "lines": [{"item_id": item.json()["id"], "estimated_quantity": "2.500"}],
    })
    assert recipe.status_code == 201, recipe.text
    appointment = await client.post("/api/appointments", headers=headers, json={
        "patient_id": str(ids["patient"]), "doctor_id": str(ids["doctor"]), "room_id": str(ids["room"]),
        "starts_at": "2026-12-02T09:00:00+02:00", "duration_minutes": 30,
        "status": "scheduled", "appointment_type": "T30 fictiv",
    })
    assert appointment.status_code == 201, appointment.text
    async with sessions() as session:
        plan = TreatmentPlan(clinic_id=ids["clinic"], patient_id=ids["patient"], title="Plan fictiv",
            status="accepted", version=1, accepted_version=1, created_by_id=ids["manager"])
        session.add(plan)
        await session.flush()
        stage = TreatmentPlanStage(clinic_id=ids["clinic"], plan_id=plan.id, position=1, title="Etapă")
        session.add(stage)
        await session.flush()
        session.add(TreatmentPlanItem(clinic_id=ids["clinic"], plan_id=plan.id, stage_id=stage.id,
            position=1, procedure_catalog_id=ids["service"], procedure_code="T30", procedure_name="Test service",
            currency="RON", estimated_price=100, estimated_duration_minutes=5, status="active",
            appointment_id=appointment.json()["id"]))
        await session.commit()
    response = await client.get("/api/estimates/materials?from_date=2026-12-01&horizon_days=7", headers=headers)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["estimated_not_actual"] is True
    line = result["appointments"][0]["procedures"][0]["lines"][0]
    assert (line["estimated_quantity"], line["unit"], line["available"], line["shortage"]) == ("2.500", "ml", "20.000", "0.000")
    assert result["lots"][0]["on_hand"] == "20.000"
    assert result["lots"][0]["expires_on"] == "2027-01-01"
    assert "consumul real se consultă separat" in result["actuals_note"]


@pytest.mark.asyncio
async def test_local_dst_day_and_period_limits(estimate_env):
    client, sessions, ids = estimate_env
    async with sessions() as session:
        for starts_at, seconds in (("2026-03-29T03:30:00+03:00", 40), ("2026-03-30T00:00:00+03:00", 80)):
            appointment = Appointment(clinic_id=ids["clinic"], patient_id=ids["patient"],
                doctor_id=ids["doctor"], room_id=ids["room"], starts_at=datetime.fromisoformat(starts_at),
                duration_minutes=30, status="completed", appointment_type="DST test")
            session.add(appointment)
            await session.flush()
            procedure = PerformedProcedure(clinic_id=ids["clinic"], appointment_id=appointment.id,
                patient_id=ids["patient"], procedure_catalog_id=ids["service"], executed_by_id=ids["doctor"],
                procedure_code="T30", procedure_name="Test service", procedure_base_price=100,
                procedure_default_duration=5, status="completed")
            session.add(procedure)
            await session.flush()
            session.add(ProcedureExecutionSegment(performed_procedure_id=procedure.id, segment_type="run",
                started_at=appointment.starts_at, ended_at=appointment.starts_at + timedelta(seconds=seconds),
                duration_seconds=seconds))
        await session.commit()
    headers = token(ids, "manager")
    dst_day = await client.get("/api/estimates/durations?from_date=2026-03-29&to_date=2026-03-29", headers=headers)
    assert dst_day.status_code == 200
    assert dst_day.json()["period"] == {"from": "2026-03-29", "to": "2026-03-29", "timezone": "Europe/Bucharest"}
    assert dst_day.json()["cohorts"][0]["n"] == 1
    assert dst_day.json()["cohorts"][0]["estimate"] is None
    assert dst_day.json()["cohorts"][0]["state"] == "insufficient_data"
    longest = await client.get("/api/estimates/delays?from_date=2025-11-29&to_date=2026-11-29", headers=headers)
    assert longest.status_code == 200
    invalid = await client.get("/api/estimates/delays?from_date=2025-11-28&to_date=2026-11-29", headers=headers)
    assert invalid.status_code == 422
    invalid_horizon = await client.get("/api/estimates/materials?horizon_days=91", headers=headers)
    assert invalid_horizon.status_code == 422
