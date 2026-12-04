"""T27 simulated clinical-entry proposals and explicit T05 draft confirmation."""

from datetime import UTC, datetime
from hashlib import sha256
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai_common import (
    ClinicalEntryRequest,
    ClinicalProposalResult,
    ClinicalSource,
    get_ai_provider,
)
from app.auth.service import require_roles
from app.clinical_notes.router import ClinicalNoteCreate, _note_response
from app.database import (
    AIEntryProposal,
    Appointment,
    AuditEvent,
    ClinicalDocument,
    ClinicalNote,
    Patient,
    User,
    get_db,
)

router = APIRouter(prefix="/ai-entry", tags=["ai-entry"])
CLINICAL_ROLES = ("clinic_manager", "doctor", "administrator")
class ProposalInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    source_kind: Literal["text", "dictation", "document"]
    appointment_id: UUID | None = None
    document_id: UUID | None = None
    content: str = Field(default="", max_length=5000)


class ConfirmationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    note_type: Literal["note", "finding", "alert", "diagnosis", "treatment_plan"]
    content: str = Field(min_length=1, max_length=5000)

    @field_validator("content")
    @classmethod
    def not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Clinical note content cannot be empty")
        return value


async def _patient(db: AsyncSession, patient_id: UUID, user: User) -> Patient:
    patient = await db.scalar(select(Patient).where(Patient.id == patient_id, Patient.clinic_id == user.clinic_id))
    if not patient:
        raise HTTPException(404, "Pacient inexistent sau acces refuzat")
    return patient


async def _validate_refs(
    db: AsyncSession, patient_id: UUID, appointment_id: UUID | None, document_id: UUID | None,
    source_kind: str, fingerprint: str | None, source_text: str, user: User, *, lock: bool,
) -> tuple[str, ClinicalDocument | None]:
    await _patient(db, patient_id, user)
    if appointment_id:
        query = select(Appointment).where(
            Appointment.id == appointment_id, Appointment.clinic_id == user.clinic_id
        )
        if lock:
            query = query.with_for_update()
        appointment = await db.scalar(query)
        if not appointment or appointment.patient_id != patient_id:
            raise HTTPException(422, "Programarea nu aparține acestui pacient")
    if source_kind == "document":
        if not document_id:
            raise HTTPException(422, "Este necesar un document activ")
        query = select(ClinicalDocument).where(
            ClinicalDocument.id == document_id,
            ClinicalDocument.clinic_id == user.clinic_id,
            ClinicalDocument.patient_id == patient_id,
        )
        if lock:
            query = query.with_for_update()
        document = await db.scalar(query)
        if not document:
            raise HTTPException(404, "Document inexistent sau acces refuzat")
        if document.status != "active":
            raise HTTPException(409, "Documentul este arhivat")
        if document.appointment_id and document.appointment_id != appointment_id:
            raise HTTPException(422, "Documentul aparține altei programări")
        if fingerprint is not None and document.sha256 != fingerprint:
            raise HTTPException(409, "Documentul s-a schimbat după crearea propunerii")
        return document.sha256, document
    if document_id:
        raise HTTPException(422, "Un document se poate atașa doar unei propuneri din document")
    source_fingerprint = sha256(source_text.encode()).hexdigest()
    if fingerprint is not None and fingerprint != source_fingerprint:
        raise HTTPException(409, "Textul sursă s-a schimbat după crearea propunerii")
    return source_fingerprint, None


async def _serialize(db: AsyncSession, proposal: AIEntryProposal) -> dict:
    note = None
    if proposal.status == "confirmed":
        note_row = await db.scalar(select(ClinicalNote).where(ClinicalNote.source_ai_entry_id == proposal.id))
        if note_row:
            author = await db.scalar(select(User).where(User.id == note_row.author_id))
            note = _note_response(note_row, author.full_name if author else "Unknown")
    return {
        "id": proposal.id,
        "patient_id": proposal.patient_id,
        "appointment_id": proposal.appointment_id,
        "author_id": proposal.author_id,
        "source": {
            "kind": proposal.source_kind,
            "document_id": proposal.source_document_id,
            "fingerprint": proposal.source_fingerprint,
            "content": proposal.source_text,
        },
        "note_type": proposal.note_type,
        "content": proposal.proposed_content,
        "status": proposal.status,
        "note_id": note.id if note else None,
        "note": note,
        "created_at": proposal.created_at.isoformat(),
        "discarded_at": proposal.discarded_at.isoformat() if proposal.discarded_at else None,
    }


@router.post("/patients/{patient_id}/proposals", status_code=201)
async def create_proposal(
    patient_id: UUID, payload: ProposalInput, db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles(*CLINICAL_ROLES)),
) -> dict:
    fingerprint, document = await _validate_refs(
        db, patient_id, payload.appointment_id, payload.document_id, payload.source_kind, None, payload.content, user, lock=False
    )
    if document:
        fingerprint = document.sha256
    source = ClinicalSource(
        kind=payload.source_kind, reference_id=str(payload.document_id) if document else None,
        fingerprint=fingerprint,
    )
    try:
        request = ClinicalEntryRequest(source=source, content=payload.content)
    except ValidationError as exc:
        raise HTTPException(422, "Textul este obligatoriu pentru text și transcript") from exc
    try:
        result = ClinicalProposalResult.model_validate(get_ai_provider().propose_clinical_entry(request))
    except Exception as exc:  # provider failure is a safe request failure; no proposal is persisted
        raise HTTPException(503, "Furnizorul simulat nu este disponibil") from exc
    if not result.proposal:
        raise HTTPException(422, result.unsupported_reason or "Intrare nesuportată")
    proposal = AIEntryProposal(
        clinic_id=user.clinic_id, patient_id=patient_id, appointment_id=payload.appointment_id,
        author_id=user.id, source_kind=payload.source_kind,
        source_document_id=payload.document_id, source_fingerprint=fingerprint,
        source_text=payload.content,
        note_type=result.proposal.note_type, proposed_content=result.proposal.content, status="proposed",
    )
    db.add(proposal)
    await db.flush()
    db.add(AuditEvent(clinic_id=user.clinic_id, actor_id=user.id, entity_type="ai_entry_proposal",
                      entity_id=proposal.id, action="created"))
    await db.commit()
    await db.refresh(proposal)
    return await _serialize(db, proposal)


@router.get("/patients/{patient_id}/proposals")
async def list_proposals(
    patient_id: UUID, db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles(*CLINICAL_ROLES)),
) -> list[dict]:
    await _patient(db, patient_id, user)
    rows = await db.scalars(select(AIEntryProposal).where(
        AIEntryProposal.clinic_id == user.clinic_id,
        AIEntryProposal.patient_id == patient_id,
        AIEntryProposal.author_id == user.id,
    ).order_by(AIEntryProposal.created_at.desc(), AIEntryProposal.id))
    return [await _serialize(db, row) for row in rows]


@router.post("/proposals/{proposal_id}/confirm")
async def confirm_proposal(
    proposal_id: UUID, payload: ConfirmationInput, db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles(*CLINICAL_ROLES)),
) -> dict:
    proposal = await db.scalar(select(AIEntryProposal).where(
        AIEntryProposal.id == proposal_id,
        AIEntryProposal.clinic_id == user.clinic_id,
        AIEntryProposal.author_id == user.id,
    ).with_for_update())
    if not proposal:
        raise HTTPException(404, "Propunere inexistentă sau acces refuzat")
    if proposal.status == "confirmed":
        return await _serialize(db, proposal)
    if proposal.status != "proposed":
        raise HTTPException(409, "O propunere respinsă nu poate fi confirmată")
    await _validate_refs(
        db, proposal.patient_id, proposal.appointment_id, proposal.source_document_id,
        proposal.source_kind, proposal.source_fingerprint, proposal.source_text, user, lock=True,
    )
    # Reuse T05's request validation and keep its draft-only lifecycle and author rules.
    note_payload = ClinicalNoteCreate(
        patient_id=proposal.patient_id, appointment_id=proposal.appointment_id,
        note_type=payload.note_type, content=payload.content, is_alert=payload.note_type == "alert",
    )
    note = ClinicalNote(
        clinic_id=user.clinic_id, patient_id=note_payload.patient_id,
        appointment_id=note_payload.appointment_id, author_id=user.id,
        note_type=note_payload.note_type, title=note_payload.title, content=note_payload.content,
        tooth_fdi=note_payload.tooth_fdi, tooth_surface=note_payload.tooth_surface,
        is_alert=note_payload.is_alert, status="draft", source_ai_entry_id=proposal.id,
    )
    # rollback expires `user`, so keep the ids needed to recover a lost race.
    clinic_id, author_id = user.clinic_id, user.id
    proposal.status = "confirmed"
    proposal.note_type = note_payload.note_type
    proposal.proposed_content = note_payload.content
    try:
        db.add(note)
        await db.flush()
        db.add(AuditEvent(clinic_id=clinic_id, actor_id=author_id, entity_type="clinical_note",
                          entity_id=note.id, action="created"))
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        existing = await db.scalar(select(AIEntryProposal).where(
            AIEntryProposal.id == proposal_id, AIEntryProposal.clinic_id == clinic_id,
            AIEntryProposal.author_id == author_id,
        ))
        if existing and existing.status == "confirmed":
            return await _serialize(db, existing)
        raise HTTPException(409, "Propunerea nu a putut fi confirmată") from exc
    await db.refresh(proposal)
    return await _serialize(db, proposal)


@router.post("/proposals/{proposal_id}/discard")
async def discard_proposal(
    proposal_id: UUID, db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles(*CLINICAL_ROLES)),
) -> dict:
    proposal = await db.scalar(select(AIEntryProposal).where(
        AIEntryProposal.id == proposal_id,
        AIEntryProposal.clinic_id == user.clinic_id,
        AIEntryProposal.author_id == user.id,
    ).with_for_update())
    if not proposal:
        raise HTTPException(404, "Propunere inexistentă sau acces refuzat")
    if proposal.status == "confirmed":
        raise HTTPException(409, "O propunere confirmată nu poate fi respinsă")
    if proposal.status == "proposed":
        proposal.status = "discarded"
        proposal.discarded_at = datetime.now(UTC)
        db.add(AuditEvent(clinic_id=user.clinic_id, actor_id=user.id, entity_type="ai_entry_proposal",
                          entity_id=proposal.id, action="discarded"))
        await db.commit()
        await db.refresh(proposal)
    return await _serialize(db, proposal)
