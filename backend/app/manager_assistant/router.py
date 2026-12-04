import logging
from datetime import date
from uuid import UUID

from fastapi import APIRouter, Depends
from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai_common import QuestionIntentResult, QuestionRequest, get_ai_provider
from app.ai_common.contracts import StrictModel
from app.auth.service import require_roles
from app.database import User, get_db
from app.reports.router import _report

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/manager-assistant", tags=["manager-assistant"])
MANAGER_ROLES = ("clinic_manager", "administrator")
READ_ONLY_NOTICE = (
    "Asistentul este doar de consultare și nu execută acțiuni; modificările se fac din paginile "
    "existente (de exemplu Calendar, Pacienți sau Stocuri), cu permisiunile lor."
)


class ManagerQuestion(StrictModel):
    question: str = Field(min_length=1, max_length=1000)
    start: date = Field(alias="from")
    end: date = Field(alias="to")
    doctor_id: UUID | None = None
    room_id: UUID | None = None
    site_id: UUID | None = None


def _no_report(clarification: str) -> dict:
    return {"mode": "simulated", "report": None, "clarification": f"{clarification} {READ_ONLY_NOTICE}"}


def _interpret(question: str) -> QuestionIntentResult | None:
    """Provider output is untrusted: any failure or malformed result means no intent."""
    try:
        raw = get_ai_provider().interpret_question(QuestionRequest(question=question))
        return QuestionIntentResult.model_validate(raw.model_dump(warnings=False))
    except Exception:  # noqa: BLE001
        logger.warning("manager_assistant.provider_failed")  # no traceback: it may echo the question
        return None


@router.post("/question")
async def ask_manager_question(
    payload: ManagerQuestion,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles(*MANAGER_ROLES)),
) -> dict:
    prefix, separator, indicator = payload.question.strip().partition(":")
    requested_indicator = indicator.strip()
    result = _interpret(payload.question)
    if result is None:
        return _no_report("Interpretarea simulată nu este disponibilă.")
    if not separator or prefix.casefold() != "indicator" or not requested_indicator:
        return _no_report(result.unsupported_reason or "Indicați explicit cheia unui raport T24.")
    if result.intent is None:
        return _no_report(result.unsupported_reason or "Nu am putut identifica raportul cerut.")
    # The provider proposes only a key; the server binds it to the explicit input and T24 allow-list.
    if result.intent.indicator != requested_indicator:
        return _no_report("Intenția simulată nu corespunde indicatorului solicitat. Reformulați folosind o cheie T24.")

    report = await _report(
        requested_indicator, payload.start, payload.end, payload.doctor_id,
        payload.room_id, payload.site_id, db, user,
    )
    return {"mode": "simulated", "report": report, "clarification": None}
