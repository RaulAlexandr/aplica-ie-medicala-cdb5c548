from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai_common import QuestionRequest, get_ai_provider
from app.ai_common.contracts import StrictModel
from app.auth.service import require_roles
from app.database import User, get_db
from app.reports.router import _report

router = APIRouter(prefix="/manager-assistant", tags=["manager-assistant"])
MANAGER_ROLES = ("clinic_manager", "administrator")


class ManagerQuestion(StrictModel):
    question: str = Field(min_length=1, max_length=1000)
    start: date = Field(alias="from")
    end: date = Field(alias="to")
    doctor_id: UUID | None = None
    room_id: UUID | None = None
    site_id: UUID | None = None


@router.post("/question")
async def ask_manager_question(
    payload: ManagerQuestion,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles(*MANAGER_ROLES)),
) -> dict:
    prefix, separator, indicator = payload.question.strip().partition(":")
    if not separator or prefix.casefold() != "indicator" or not indicator.strip():
        result = get_ai_provider().interpret_question(QuestionRequest(question=payload.question))
        return {"mode": result.mode, "report": None,
                "clarification": result.unsupported_reason or "Indicați explicit cheia unui raport T24."}

    requested_indicator = indicator.strip()
    result = get_ai_provider().interpret_question(QuestionRequest(question=payload.question))
    if result.intent is None:
        return {"mode": result.mode, "report": None,
                "clarification": result.unsupported_reason or "Nu am putut identifica raportul cerut."}
    # The provider proposes only a key; the server binds it to the explicit input and T24 allow-list.
    if result.intent.indicator != requested_indicator:
        return {"mode": result.mode, "report": None,
                "clarification": "Intenția simulată nu corespunde indicatorului solicitat. Reformulați folosind o cheie T24."}

    report = await _report(
        requested_indicator, payload.start, payload.end, payload.doctor_id,
        payload.room_id, payload.site_id, db, user,
    )
    return {"mode": result.mode, "report": report, "clarification": None}
