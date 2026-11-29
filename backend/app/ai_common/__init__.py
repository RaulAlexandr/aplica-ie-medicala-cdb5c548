"""Shared, simulated AI contracts. Providers return proposals, never clinical facts."""

from app.ai_common.contracts import (
    ClinicalEntryRequest,
    ClinicalProposal,
    ClinicalProposalResult,
    ClinicalSource,
    QuestionIntent,
    QuestionIntentResult,
    QuestionRequest,
    RuleIntent,
    RuleIntentRequest,
    RuleIntentResult,
)
from app.ai_common.provider import AIProvider, SimulatedAIProvider, get_ai_provider

__all__ = [
    "AIProvider",
    "ClinicalEntryRequest",
    "ClinicalProposal",
    "ClinicalProposalResult",
    "ClinicalSource",
    "QuestionIntent",
    "QuestionIntentResult",
    "QuestionRequest",
    "RuleIntent",
    "RuleIntentRequest",
    "RuleIntentResult",
    "SimulatedAIProvider",
    "get_ai_provider",
]
