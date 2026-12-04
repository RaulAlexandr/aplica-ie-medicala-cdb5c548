import hashlib
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai_common import RuleIntentRequest, RuleIntentResult, get_ai_provider
from app.auth.service import require_roles
from app.automations.models import AutomationRule, AutomationRuleVersion
from app.automations.router import RuleInput, _validate_target, _version_out
from app.automations.service import MATERIALS_HORIZON_REVIEW, simulate_material_horizon
from app.conversational_rules.models import ConversationalRuleProposal
from app.database import User, get_db, utcnow

router = APIRouter(prefix="/conversational-rules", tags=["conversational-rules"])
MANAGERS = ("clinic_manager", "administrator")


class ProposalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(min_length=1, max_length=1000)
    client_request_id: UUID


class EmptyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _signature(description: str) -> str:
    return hashlib.sha256(description.encode("utf-8")).hexdigest()


def _proposal_out(proposal: ConversationalRuleProposal) -> dict:
    return {"id": str(proposal.id), "status": proposal.status, "intent": proposal.intent,
            "definition": proposal.definition, "created_at": proposal.created_at.isoformat()}


def _intent_definition(intent) -> dict:
    if intent.kind != "materials_horizon_review" or intent.materials_horizon_days != 7:
        raise ValueError("Intenția nu este acceptată")
    return {
        "name": "Verificare necesar materiale · 7 zile",
        "trigger": MATERIALS_HORIZON_REVIEW,
        "trigger_config": {"horizon_days": intent.materials_horizon_days},
        "conditions": [],
        "action": {"target_type": "role", "target_value": "clinic_manager",
                   "title_template": "Verifică {{stock.item}} pentru {{days}} zile", "due_in_days": 0},
        "mode": "approval",
    }


async def _owned_proposal(db: AsyncSession, clinic_id: UUID, proposal_id: UUID, *, lock=False):
    query = select(ConversationalRuleProposal).where(
        ConversationalRuleProposal.id == proposal_id,
        ConversationalRuleProposal.clinic_id == clinic_id,
    )
    if lock:
        query = query.with_for_update()
    proposal = await db.scalar(query)
    if proposal is None:
        raise HTTPException(404, "Propunerea nu a fost găsită")
    return proposal


async def _proposal_rule(db: AsyncSession, proposal_id: UUID):
    rule = await db.scalar(select(AutomationRule).where(
        AutomationRule.conversational_proposal_id == proposal_id,
    ))
    if rule is None:
        return None
    version = await db.scalar(select(AutomationRuleVersion).where(
        AutomationRuleVersion.rule_id == rule.id,
        AutomationRuleVersion.clinic_id == rule.clinic_id,
        AutomationRuleVersion.version == rule.current_version,
    ))
    return (rule, version) if version else None


@router.post("/proposals", status_code=201)
async def create_proposal(payload: ProposalRequest, response: Response,
                          user: User = Depends(require_roles(*MANAGERS)),
                          db: AsyncSession = Depends(get_db)) -> dict:
    clinic_id = user.clinic_id
    signature = _signature(payload.description)
    existing = await db.scalar(select(ConversationalRuleProposal).where(
        ConversationalRuleProposal.clinic_id == clinic_id,
        ConversationalRuleProposal.client_request_id == str(payload.client_request_id),
    ))
    if existing:
        if existing.request_signature != signature:
            raise HTTPException(409, "Cheia cererii a fost folosită pentru alt text")
        response.status_code = 200
        return _proposal_out(existing)

    try:
        result = get_ai_provider().propose_rule_intent(RuleIntentRequest(description=payload.description))
        result = RuleIntentResult.model_validate(result.model_dump())
    except Exception as exc:  # Provider output is untrusted, even when its interface is typed.
        raise HTTPException(502, "Intenția simulată nu a putut fi validată") from exc
    if result.intent is None:
        response.status_code = 200
        return {"status": "clarification", "mode": result.mode, "unsupported_reason": result.unsupported_reason}
    try:
        definition = _intent_definition(result.intent)
        rule_input = RuleInput.model_validate(definition)
    except Exception as exc:
        raise HTTPException(502, "Intenția simulată nu a produs o configurație T25 validă") from exc

    proposal = ConversationalRuleProposal(
        id=uuid4(), clinic_id=clinic_id, created_by_id=user.id,
        client_request_id=str(payload.client_request_id), request_signature=signature,
        intent=result.intent.model_dump(mode="json"), definition=rule_input.model_dump(),
        status="draft", created_at=utcnow(), updated_at=utcnow(),
    )
    db.add(proposal)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        existing = await db.scalar(select(ConversationalRuleProposal).where(
            ConversationalRuleProposal.clinic_id == clinic_id,
            ConversationalRuleProposal.client_request_id == str(payload.client_request_id),
        ))
        if existing and existing.request_signature == signature:
            response.status_code = 200
            return _proposal_out(existing)
        raise HTTPException(409, "Propunerea a fost modificată simultan")
    return _proposal_out(proposal)


@router.get("/proposals/{proposal_id}")
async def get_proposal(proposal_id: UUID, user: User = Depends(require_roles(*MANAGERS)),
                       db: AsyncSession = Depends(get_db)) -> dict:
    return _proposal_out(await _owned_proposal(db, user.clinic_id, proposal_id))


@router.put("/proposals/{proposal_id}")
async def edit_proposal(proposal_id: UUID, payload: RuleInput,
                        user: User = Depends(require_roles(*MANAGERS)),
                        db: AsyncSession = Depends(get_db)) -> dict:
    proposal = await _owned_proposal(db, user.clinic_id, proposal_id, lock=True)
    if proposal.status != "draft":
        raise HTTPException(409, "Propunerea a fost deja aprobată")
    if payload.trigger != MATERIALS_HORIZON_REVIEW:
        raise HTTPException(422, "Propunerea T29 trebuie să folosească verificarea necesarului")
    await _validate_target(db, user.clinic_id, payload)
    proposal.definition = payload.model_dump()
    proposal.updated_at = utcnow()
    await db.commit()
    return _proposal_out(proposal)


@router.post("/proposals/{proposal_id}/simulate")
async def preview_proposal(proposal_id: UUID, _payload: EmptyRequest,
                           user: User = Depends(require_roles(*MANAGERS)),
                           db: AsyncSession = Depends(get_db)) -> dict:
    proposal = await _owned_proposal(db, user.clinic_id, proposal_id)
    try:
        definition = RuleInput.model_validate(proposal.definition)
    except Exception as exc:
        raise HTTPException(409, "Configurația propunerii nu mai este validă") from exc
    if definition.trigger != MATERIALS_HORIZON_REVIEW:
        raise HTTPException(409, "Tipul propunerii nu este acceptat")
    preview = await simulate_material_horizon(db, user.clinic_id, user.id,
                                               definition.trigger_config, definition.action)
    return {"source": "simulated", **preview}


@router.post("/proposals/{proposal_id}/approve")
async def approve_proposal(proposal_id: UUID, _payload: EmptyRequest,
                           user: User = Depends(require_roles(*MANAGERS)),
                           db: AsyncSession = Depends(get_db)) -> dict:
    proposal = await _owned_proposal(db, user.clinic_id, proposal_id, lock=True)
    if proposal.status == "approved":
        approved = await _proposal_rule(db, proposal_id)
        if approved:
            return _version_out(*approved)
        raise HTTPException(409, "Regula aprobată nu a fost găsită")
    try:
        payload = RuleInput.model_validate(proposal.definition)
        if payload.trigger != MATERIALS_HORIZON_REVIEW:
            raise ValueError("Declanșator T29 nepermis")
    except Exception as exc:
        raise HTTPException(409, "Configurația propunerii nu mai este validă") from exc
    await _validate_target(db, user.clinic_id, payload)

    now, rule_id, version_id = utcnow(), uuid4(), uuid4()
    rule = AutomationRule(id=rule_id, clinic_id=user.clinic_id, current_version=1,
                          conversational_proposal_id=proposal.id, created_by_id=user.id, created_at=now)
    version = AutomationRuleVersion(
        id=version_id, clinic_id=user.clinic_id, rule_id=rule_id, version=1,
        name=payload.name.strip(), trigger=payload.trigger, trigger_config=payload.trigger_config,
        conditions=payload.conditions, action=payload.action, mode=payload.mode,
        is_active=False, created_by_id=user.id, created_at=now,
    )
    proposal.status, proposal.updated_at = "approved", now
    db.add_all([rule, version])
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        approved = await _proposal_rule(db, proposal_id)
        if approved:
            return _version_out(*approved)
        raise HTTPException(409, "Aprobarea s-a schimbat simultan")
    return _version_out(rule, version)
