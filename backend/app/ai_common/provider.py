from typing import ClassVar, Protocol

from app.ai_common.contracts import (
    ClinicalEntryRequest,
    ClinicalProposal,
    ClinicalProposalResult,
    QuestionIntent,
    QuestionIntentResult,
    QuestionRequest,
    RuleIntent,
    RuleIntentRequest,
    RuleIntentResult,
)


class AIProvider(Protocol):
    def propose_clinical_entry(self, request: ClinicalEntryRequest) -> ClinicalProposalResult: ...

    def interpret_question(self, request: QuestionRequest) -> QuestionIntentResult: ...

    def propose_rule_intent(self, request: RuleIntentRequest) -> RuleIntentResult: ...


class SimulatedAIProvider:
    """Deterministic allow-list simulator. It never reads a database, file, or network."""

    name = "simulated"

    _NOTE_TYPES: ClassVar[set[str]] = {"note", "finding", "alert", "diagnosis", "treatment_plan"}
    _INDICATORS: ClassVar[set[str]] = {
        "appointments_total", "appointments_cancelled", "appointments_no_show", "appointments_completed",
        "cancellation_rate", "no_show_rate", "room_occupancy", "procedure_estimated_duration",
        "procedure_measured_duration", "procedure_manual_duration", "treatment_items_uncontinued",
        "services_performed", "receipts_net_by_method", "financial_reversals", "consumptions",
    }
    _MATERIAL_PHRASES: ClassVar[set[str]] = {
        "verifică materialele pentru șapte zile",
        "verifica materialele pentru sapte zile",
        "verifică materialele pentru 7 zile",
        "verifica materialele pentru 7 zile",
    }

    def propose_clinical_entry(self, request: ClinicalEntryRequest) -> ClinicalProposalResult:
        if not request.content.strip():
            reason = "Nu există fragment furnizat de apelant; simulatorul nu face OCR din documente."
            return ClinicalProposalResult(source=request.source, unsupported_reason=reason)
        kind, separator, text = request.content.partition(":")
        note_type = kind.strip().casefold()
        text = text.strip()
        if not separator or note_type not in self._NOTE_TYPES or not text:
            reason = "Simulatorul acceptă doar intrarea explicită de forma tip: text; nu interpretează liber conținut clinic."
            return ClinicalProposalResult(source=request.source, unsupported_reason=reason)
        return ClinicalProposalResult(
            source=request.source,
            proposal=ClinicalProposal(note_type=note_type, content=text),
        )

    def interpret_question(self, request: QuestionRequest) -> QuestionIntentResult:
        prefix, separator, indicator = request.question.strip().partition(":")
        indicator = indicator.strip()
        if separator and prefix.casefold() == "indicator" and indicator in self._INDICATORS:
            return QuestionIntentResult(intent=QuestionIntent(indicator=indicator))
        return QuestionIntentResult(
            unsupported_reason="Simulatorul acceptă doar forma explicită indicator:<cheie T24>; valorile se citesc din raportul autorizat.",
        )

    def propose_rule_intent(self, request: RuleIntentRequest) -> RuleIntentResult:
        description = " ".join(request.description.casefold().split())
        if description in self._MATERIAL_PHRASES:
            return RuleIntentResult(intent=RuleIntent())
        return RuleIntentResult(
            unsupported_reason="Simulatorul recunoaște doar cererea explicită de verificare a materialelor pentru șapte zile.",
        )


def get_ai_provider(provider: AIProvider | None = None) -> AIProvider:
    """Allow a caller/test to inject an implementation; production defaults to the simulator."""
    return provider if provider is not None else SimulatedAIProvider()
