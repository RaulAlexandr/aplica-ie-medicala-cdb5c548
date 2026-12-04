import re
import time
import traceback
from contextlib import asynccontextmanager
from datetime import timedelta
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from jose import JWTError, jwt
from sqlalchemy import update

from app.ai_entry.router import router as ai_entry_router
from app.appointment_procedures.router import router as appointment_procedures_router
from app.appointments.router import availability_router, staff_router
from app.appointments.router import router as appointments_router
from app.auth.router import router as auth_router
from app.auth.service import require_domain
from app.automations.router import router as automations_router
from app.cabinet_ready.router import router as cabinet_ready_router
from app.clinic.router import router as clinic_router
from app.clinical_notes.router import router as clinical_notes_router
from app.collab.router import router as collab_router
from app.comms.router import router as comms_router
from app.config import settings
from app.conversational_rules.router import router as conversational_rules_router
from app.database import (
    AccessLog,
    Appointment,
    ClinicalDocument,
    ClinicalNote,
    Patient,
    PatientForm,
    PerformedProcedure,
    PeriodontalAssessment,
    RefreshToken,
    SessionLocal,
    TreatmentPlan,
    User,
    get_db,
    utcnow,
)
from app.documents.router import router as documents_router
from app.equipment.router import router as equipment_router
from app.estimates.router import router as estimates_router
from app.feedback.router import router as feedback_router
from app.finance.router import router as finance_router
from app.forms.router import router as forms_router
from app.import_export.router import router as import_export_router
from app.inventory.router import router as inventory_router
from app.locations.router import router as locations_router
from app.manager_assistant.router import router as manager_assistant_router
from app.materials.router import router as materials_router
from app.odontogram.router import router as odontogram_router
from app.operations.observability import log_event
from app.operations.readiness import check_readiness
from app.patients.router import router as patients_router
from app.performed_procedures.router import router as performed_procedures_router
from app.periodontal.router import router as periodontal_router
from app.portal.router import router as portal_router
from app.procedures.router import router as procedures_router
from app.reports.router import router as reports_router
from app.rooms_router import router as rooms_router
from app.security.router import router as security_router
from app.staff.router import router as staff_management_router
from app.sterilization.router import router as sterilization_router
from app.team.router import router as team_router
from app.treatment_plans.router import router as treatment_plans_router
from app.waitlist.router import router as waitlist_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    yield


app = FastAPI(title="DentaCare API", version="0.1.0", lifespan=lifespan)


def domain(key: str) -> list:
    """F15 router-level gate; portal_requests, feedback and access_log are gated inside their routers."""
    return [Depends(require_domain(key))]


@asynccontextmanager
async def _audit_session():
    override = app.dependency_overrides.get(get_db)
    if override:
        generator = override()
        session = await anext(generator)
        try:
            yield session
        finally:
            await generator.aclose()
    else:
        async with SessionLocal() as session:
            yield session
app.add_middleware(CORSMiddleware, allow_origins=[origin.strip() for origin in settings.cors_origins.split(",")], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def security_and_patient_access(request: Request, call_next):
    request_id = request.headers.get("x-request-id", "")
    if not re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", request_id):
        request_id = str(uuid4())
    request.state.request_id = request_id
    started = time.monotonic()
    unhandled_error = False
    try:
        response = await call_next(request)
    except Exception as exc:  # noqa: BLE001 - convert unhandled failures to safe 500 responses
        unhandled_error = True
        stack = [f"{frame.filename}:{frame.lineno}:{frame.name}" for frame in traceback.extract_tb(exc.__traceback__)]
        log_event(40, "request.exception", request_id=request_id, method=request.method,
                  path=request.url.path, status_code=500, stack=stack)
        response = JSONResponse(status_code=500, content={"detail": "Eroare internă.", "request_id": request_id})
    response.headers["X-Request-ID"] = request_id
    log_event(20 if response.status_code < 500 else 40, "request.completed", request_id=request_id,
              method=request.method, path=request.url.path, status_code=response.status_code,
              duration_ms=round((time.monotonic() - started) * 1000, 2))
    if response.status_code == 500 and not unhandled_error:
        stack = [f"{frame.filename}:{frame.lineno}:{frame.name}" for frame in traceback.extract_stack()[:-1]]
        log_event(40, "request.error_response", request_id=request_id, method=request.method,
                  path=request.url.path, status_code=500, stack=stack)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "no-referrer"
    if (request.url.path.startswith("/api/")
            and (request.url.path in {"/api/auth/register", "/api/auth/login", "/api/auth/refresh",
                                     "/api/portal/auth/login", "/api/portal/auth/refresh"}
                 or request.headers.get("authorization", "").lower().startswith("bearer "))
            and "no-store" not in response.headers.get("Cache-Control", "").lower()):
        response.headers["Cache-Control"] = "no-store"
    if settings.https_enabled:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if request.method == "GET" and response.status_code < 400:
        parts = request.url.path.strip("/").split("/")
        patient_id = None
        action = None
        if len(parts) >= 2 and parts[0] == "api":
            try:
                if parts[1] == "patients" and len(parts) >= 3 and parts[2] not in {"count"}:
                    patient_id = UUID(parts[2]); action = "patient.read"
                elif "patients" in parts:
                    index = parts.index("patients")
                    patient_id = UUID(parts[index + 1]); action = f"{parts[1]}.read"
                elif parts[1] == "documents" and len(parts) == 3 or parts[1] == "documents" and len(parts) == 4 and parts[-1] == "content":
                    async with _audit_session() as db:
                        document = await db.get(ClinicalDocument, UUID(parts[2]))
                        if document:
                            patient_id = document.patient_id
                            action = "document.download" if request.query_params.get("download") == "true" or document.content_type == "application/pdf" else "document.read"
                elif parts[1] == "clinical-notes" and len(parts) in {3, 4}:
                    async with _audit_session() as db:
                        note = await db.get(ClinicalNote, UUID(parts[2]))
                        if note:
                            patient_id = note.patient_id
                            action = "clinical_note.read"
                elif parts[1] == "periodontal" and len(parts) == 4 and parts[2] == "assessments":
                    async with _audit_session() as db:
                        assessment = await db.get(PeriodontalAssessment, UUID(parts[3]))
                        if assessment:
                            patient_id = assessment.patient_id
                            action = "periodontal.read"
                elif parts[1] == "treatment-plans" and len(parts) == 3:
                    async with _audit_session() as db:
                        plan = await db.get(TreatmentPlan, UUID(parts[2]))
                        if plan:
                            patient_id = plan.patient_id
                            action = "treatment_plan.read"
                elif parts[1] == "finance" and len(parts) == 5 and parts[2] == "appointments":
                    async with _audit_session() as db:
                        appointment = await db.get(Appointment, UUID(parts[3]))
                        if appointment:
                            patient_id = appointment.patient_id
                            action = "finance.read"
                elif parts[1] == "performed-procedures":
                    if len(parts) == 2 and request.query_params.get("patient_id"):
                        patient_id = UUID(request.query_params["patient_id"])
                        action = "procedure.read"
                    elif len(parts) == 5 and parts[2] == "visit" and parts[4] == "summary":
                        async with _audit_session() as db:
                            appointment = await db.get(Appointment, UUID(parts[3]))
                            if appointment:
                                patient_id = appointment.patient_id
                                action = "procedure.read"
                    elif len(parts) in {3, 4}:
                        async with _audit_session() as db:
                            procedure = await db.get(PerformedProcedure, UUID(parts[2]))
                            if procedure:
                                patient_id = procedure.patient_id
                                action = "procedure.read"
                elif parts[1] == "forms" and len(parts) in {3, 4}:
                    async with _audit_session() as db:
                        form = await db.get(PatientForm, UUID(parts[2]))
                        if form:
                            patient_id = form.patient_id
                            action = "forms.read"
            except (ValueError, IndexError):
                patient_id = None
        authorization = request.headers.get("authorization", "")
        try:
            token = authorization.split(" ", 1)[1]
            payload = jwt.decode(token, settings.jwt_secret, algorithms=["HS256"])
            actor_id = UUID(payload["sub"])
            session_id = UUID(payload["sid"]) if payload.get("sid") else None
        except (JWTError, KeyError, ValueError, IndexError):
            actor_id = None
            session_id = None
        if parts[0] == "api" and actor_id and session_id:
            async with _audit_session() as db:
                await db.execute(update(RefreshToken).where(RefreshToken.user_id == actor_id,
                    RefreshToken.session_id == session_id, RefreshToken.revoked_at.is_(None),
                    RefreshToken.last_used_at < utcnow() - timedelta(minutes=1))
                    .values(last_used_at=utcnow()))
                await db.commit()
        if len(parts) > 1 and parts[1] == "security" and parts[-1] == "export":
            action = "patient.export"
        if patient_id and actor_id and action:
            async with _audit_session() as db:
                actor = await db.get(User, actor_id)
                patient = await db.get(Patient, patient_id)
                if actor and patient and patient.clinic_id == actor.clinic_id:
                    db.add(AccessLog(clinic_id=actor.clinic_id, actor_id=actor.id, patient_id=patient_id, action=action))
                    await db.commit()
    return response
app.include_router(auth_router, prefix="/api")
app.include_router(clinic_router, prefix="/api")
app.include_router(patients_router, prefix="/api", dependencies=domain("patients"))
app.include_router(appointments_router, prefix="/api", dependencies=domain("appointments"))
app.include_router(automations_router, prefix="/api", dependencies=domain("automations"))
app.include_router(conversational_rules_router, prefix="/api", dependencies=domain("automations"))
app.include_router(appointment_procedures_router, prefix="/api", dependencies=domain("appointments"))
app.include_router(procedures_router, prefix="/api", dependencies=domain("procedures"))
app.include_router(performed_procedures_router, prefix="/api")
app.include_router(clinical_notes_router, prefix="/api", dependencies=domain("clinical_record"))
app.include_router(ai_entry_router, prefix="/api", dependencies=domain("clinical_record"))
app.include_router(odontogram_router, prefix="/api", dependencies=domain("odontogram"))
app.include_router(periodontal_router, prefix="/api", dependencies=domain("periodontal"))
app.include_router(treatment_plans_router, prefix="/api", dependencies=domain("treatment_plans"))
app.include_router(documents_router, prefix="/api", dependencies=domain("documents"))
app.include_router(finance_router, prefix="/api", dependencies=domain("finance"))
app.include_router(equipment_router, prefix="/api", dependencies=domain("equipment"))
app.include_router(waitlist_router, prefix="/api", dependencies=domain("waitlist"))
app.include_router(inventory_router, prefix="/api", dependencies=domain("inventory"))
app.include_router(import_export_router, prefix="/api", dependencies=domain("import_export"))
app.include_router(locations_router, prefix="/api")
app.include_router(materials_router, prefix="/api", dependencies=domain("materials"))
app.include_router(forms_router, prefix="/api")
app.include_router(availability_router, prefix="/api")
app.include_router(rooms_router, prefix="/api")
app.include_router(staff_router, prefix="/api")
app.include_router(staff_management_router, prefix="/api")
app.include_router(security_router, prefix="/api")
app.include_router(reports_router, prefix="/api", dependencies=domain("reports"))
app.include_router(estimates_router, prefix="/api", dependencies=domain("estimates"))
app.include_router(manager_assistant_router, prefix="/api", dependencies=domain("manager_assistant"))
app.include_router(team_router, prefix="/api", dependencies=domain("team"))
app.include_router(collab_router, prefix="/api")
app.include_router(cabinet_ready_router, prefix="/api", dependencies=domain("cabinet_ready"))
app.include_router(comms_router, prefix="/api", dependencies=domain("comms"))
app.include_router(sterilization_router, prefix="/api", dependencies=domain("sterilization"))
app.include_router(portal_router, prefix="/api")
app.include_router(feedback_router, prefix="/api")


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/health/ready")
async def readiness():
    checks = await check_readiness(SessionLocal, settings.document_storage_dir)
    ready = all(value == "ok" for value in checks.values())
    return JSONResponse(status_code=200 if ready else 503,
                        content={"status": "ready" if ready else "not_ready", "checks": checks})
