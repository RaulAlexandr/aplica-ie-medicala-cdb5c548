from __future__ import annotations

from datetime import date, datetime, time, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.service import require_roles
from app.database import (
    Appointment,
    Clinic,
    PerformedProcedure,
    ProcedureCatalog,
    ProcedureExecutionSegment,
    Room,
    User,
    get_db,
    utcnow,
)
from app.estimates.statistics import summarize
from app.inventory.models import InventoryItem
from app.materials.router import _requirements, _stock_rows

router = APIRouter(prefix="/estimates", tags=["estimates"])
ROLES = ("clinic_manager", "administrator")
MINIMUM = 3


async def _period(db: AsyncSession, clinic_id: UUID, start: date | None, end: date | None):
    clinic = await db.get(Clinic, clinic_id)
    if clinic is None:
        raise HTTPException(404, "Clinică inexistentă")
    zone = ZoneInfo(clinic.timezone)
    today = utcnow().astimezone(zone).date()
    start, end = start or today - timedelta(days=89), end or today
    if end < start or (end - start).days + 1 > 366:
        raise HTTPException(422, "Perioada trebuie să aibă între 1 și 366 de zile locale.")
    lower = datetime.combine(start, time.min, zone).astimezone(ZoneInfo("UTC"))
    upper = datetime.combine(end + timedelta(days=1), time.min, zone).astimezone(ZoneInfo("UTC"))
    return clinic, start, end, lower, upper


async def _validate_filter(db, clinic_id, doctor_id, room_id):
    if doctor_id and not await db.scalar(select(User.id).where(User.id == doctor_id, User.clinic_id == clinic_id)):
        raise HTTPException(404, "Medic inexistent")
    if room_id and not await db.scalar(select(Room.id).where(Room.id == room_id, Room.clinic_id == clinic_id)):
        raise HTTPException(404, "Cabinet inexistent")


async def _samples(db, clinic_id, lower, upper, doctor_id, room_id):
    query = select(PerformedProcedure, Appointment).join(Appointment, Appointment.id == PerformedProcedure.appointment_id).where(
        PerformedProcedure.clinic_id == clinic_id, Appointment.clinic_id == clinic_id,
        PerformedProcedure.status == "completed", Appointment.status == "completed",
        Appointment.starts_at >= lower, Appointment.starts_at < upper,
    )
    if doctor_id:
        query = query.where(Appointment.doctor_id == doctor_id)
    if room_id:
        query = query.where(Appointment.room_id == room_id)
    rows = (await db.execute(query.order_by(Appointment.starts_at, PerformedProcedure.id))).all()
    ids = [procedure.id for procedure, _ in rows]
    segments = (await db.scalars(select(ProcedureExecutionSegment).where(
        ProcedureExecutionSegment.performed_procedure_id.in_(ids), ProcedureExecutionSegment.ended_at.is_not(None),
    ).order_by(ProcedureExecutionSegment.started_at, ProcedureExecutionSegment.id))).all() if ids else []
    grouped: dict[UUID, list[ProcedureExecutionSegment]] = {}
    for segment in segments:
        grouped.setdefault(segment.performed_procedure_id, []).append(segment)
    return rows, grouped


@router.get("/durations")
async def durations(from_date: date | None = None, to_date: date | None = None,
                    doctor_id: UUID | None = None, room_id: UUID | None = None,
                    procedure_catalog_id: UUID | None = None,
                    user: User = Depends(require_roles(*ROLES)), db: AsyncSession = Depends(get_db)):
    clinic, start, end, lower, upper = await _period(db, user.clinic_id, from_date, to_date)
    await _validate_filter(db, user.clinic_id, doctor_id, room_id)
    if procedure_catalog_id and not await db.scalar(select(ProcedureCatalog.id).where(
        ProcedureCatalog.id == procedure_catalog_id, ProcedureCatalog.clinic_id == user.clinic_id)):
        raise HTTPException(404, "Serviciu inexistent")
    rows, segments_by_id = await _samples(db, user.clinic_id, lower, upper, doctor_id, room_id)
    cohorts = {}
    for procedure, appointment in rows:
        if procedure_catalog_id and procedure.procedure_catalog_id != procedure_catalog_id:
            continue
        segments = segments_by_id.get(procedure.id, [])
        if procedure.notes and "Manual duration override:" in procedure.notes:
            continue
        runs = [segment for segment in segments if segment.segment_type == "run"]
        if not runs or any(segment.ended_at is None or segment.duration_seconds is None for segment in runs):
            continue
        key = procedure.procedure_catalog_id
        group = cohorts.setdefault(key, {"service_id": str(key), "code": procedure.procedure_code,
            "service": procedure.procedure_name, "observations": [], "baseline": []})
        group["observations"].append((appointment.starts_at, sum(segment.duration_seconds for segment in runs)))
        group["baseline"].append(procedure.procedure_default_duration * 60)
    output = []
    for group in cohorts.values():
        group["observations"].sort(key=lambda row: row[0])
        values = [seconds for _, seconds in group.pop("observations")]
        baseline = group.pop("baseline")
        group.update(summarize(values, unit="secunde", minimum=MINIMUM, baseline=baseline))
        group["cohort"] = "Manopere completed din programări completed; numai segmente run închise și măsurate; fără durată manuală."
        output.append(group)
    return {"period": {"from": start.isoformat(), "to": end.isoformat(), "timezone": clinic.timezone},
            "minimum_observations": MINIMUM, "baseline": "durata implicită capturată la manoperă; evaluare temporală rolling-origin",
            "source": "performed_procedures, procedure_execution_segments, appointments", "cohorts": output}


@router.get("/delays")
async def delays(from_date: date | None = None, to_date: date | None = None,
                 doctor_id: UUID | None = None, room_id: UUID | None = None,
                 user: User = Depends(require_roles(*ROLES)), db: AsyncSession = Depends(get_db)):
    clinic, start, end, lower, upper = await _period(db, user.clinic_id, from_date, to_date)
    await _validate_filter(db, user.clinic_id, doctor_id, room_id)
    rows, segments_by_id = await _samples(db, user.clinic_id, lower, upper, doctor_id, room_id)
    by_appointment = {}
    for procedure, appointment in rows:
        segments = [segment for segment in segments_by_id.get(procedure.id, [])
                    if segment.segment_type == "run" and segment.ended_at is not None
                    and segment.duration_seconds is not None]
        if segments:
            observed = min(segment.started_at for segment in segments)
            by_appointment.setdefault(appointment.id, (appointment.starts_at, observed))
    ordered = sorted(by_appointment.values())
    values = [(observed - scheduled).total_seconds() for scheduled, observed in ordered]
    result = summarize(values, unit="secunde", minimum=MINIMUM, baseline=[0] * len(values))
    result.update({"definition": "Primul segment run început minus starts_at programat, în programări completed; nu este întârzierea sosirii.",
                   "baseline": "zero secunde față de ora programată; evaluare temporală rolling-origin",
                   "source": "appointments.starts_at, procedure_execution_segments.started_at",
                   "period": {"from": start.isoformat(), "to": end.isoformat(), "timezone": clinic.timezone}})
    return result


@router.get("/materials")
async def materials(from_date: date | None = None, horizon_days: int = Query(default=7, ge=1, le=90),
                    user: User = Depends(require_roles(*ROLES)), db: AsyncSession = Depends(get_db)):
    clinic = await db.get(Clinic, user.clinic_id)
    if clinic is None:
        raise HTTPException(404, "Clinică inexistentă")
    start = from_date or utcnow().astimezone(ZoneInfo(clinic.timezone)).date()
    end = start + timedelta(days=horizon_days - 1)
    requirement = await _requirements(db, user, start, end)
    needed_ids = {UUID(key) for key in requirement["needed_by_item"]}
    stock = await _stock_rows(db, user.clinic_id) if needed_ids else []
    items = (await db.scalars(select(InventoryItem).where(
        InventoryItem.clinic_id == user.clinic_id, InventoryItem.id.in_(needed_ids),
    ))).all() if needed_ids else []
    item_names = {item.id: (item.name, item.unit) for item in items}
    lots = [{"item_id": str(row["item_id"]), "item_name": item_names[row["item_id"]][0],
             "unit": item_names[row["item_id"]][1], "lot_id": str(row["lot_id"]),
             "expires_on": row["expires_on"].isoformat() if row["expires_on"] else None,
             "on_hand": format(row["quantity"], ".3f")}
            for row in stock if row["item_id"] in item_names]
    return {"period": {"from": requirement["from_date"], "to": requirement["to_date"], "timezone": requirement["timezone"]},
            "method": "Determinist T18 pe rețetele active și stoc/loturi; nu este predicție validată.",
            "source": "T18 materials requirements", "estimated_not_actual": True,
            "actuals_note": "Cantitățile viitoare sunt estimări de rețetă; consumul real se consultă separat în T24, fără amestecarea valorilor.",
            "appointments": [{"id": row["id"], "local_date": row["local_date"], "status": row["status"],
                "procedures": [{"name": procedure["procedure_name"], "recipe_version": procedure.get("recipe_version"),
                    "recipe_missing": procedure["recipe_missing"], "lines": procedure["lines"]}
                    for procedure in row["procedures"]]} for row in requirement["appointments"]],
            "unknown": requirement["unknown"], "shortages": requirement["shortages"],
            "needed_by_item": requirement["needed_by_item"], "uncovered_by_item": requirement["uncovered_by_item"],
            "lots": lots}
