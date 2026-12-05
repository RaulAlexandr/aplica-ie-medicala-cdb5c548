from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

SourceKind = Literal["text", "dictation", "document"]
T24Indicator = Literal[
    "appointments_total",
    "appointments_cancelled",
    "appointments_no_show",
    "appointments_completed",
    "cancellation_rate",
    "no_show_rate",
    "room_occupancy",
    "procedure_estimated_duration",
    "procedure_measured_duration",
    "procedure_manual_duration",
    "treatment_items_uncontinued",
    "services_performed",
    "receipts_net_by_method",
    "financial_reversals",
    "consumptions",
]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class ClinicalSource(StrictModel):
    kind: SourceKind
    reference_id: str | None = Field(default=None, max_length=200)
    fingerprint: str | None = Field(default=None, max_length=128)


class ClinicalEntryRequest(StrictModel):
    source: ClinicalSource
    # For documents this is a caller-supplied excerpt; the provider never reads files or OCRs.
    content: str = Field(default="", max_length=10000)

    @model_validator(mode="after")
    def require_text_for_text_sources(self):
        if self.source.kind != "document" and not self.content.strip():
            raise ValueError("Textul propunerii este obligatoriu")
        return self


class ClinicalProposal(StrictModel):
    note_type: Literal["note", "finding", "alert", "diagnosis", "treatment_plan"]
    content: str = Field(min_length=1, max_length=5000)


class ClinicalProposalResult(StrictModel):
    mode: Literal["simulated"] = "simulated"
    source: ClinicalSource
    proposal: ClinicalProposal | None = None
    unsupported_reason: str | None = None

    @model_validator(mode="after")
    def require_exactly_one_outcome(self):
        if (self.proposal is None) == (self.unsupported_reason is None):
            raise ValueError("Răspunsul trebuie să conțină o propunere sau un motiv de refuz")
        return self


class QuestionRequest(StrictModel):
    question: str = Field(min_length=1, max_length=1000)


class QuestionIntent(StrictModel):
    kind: Literal["report_indicator"] = "report_indicator"
    indicator: T24Indicator
    requires_period: Literal[True] = True


class QuestionIntentResult(StrictModel):
    mode: Literal["simulated"] = "simulated"
    intent: QuestionIntent | None = None
    unsupported_reason: str | None = None

    @model_validator(mode="after")
    def require_exactly_one_outcome(self):
        if (self.intent is None) == (self.unsupported_reason is None):
            raise ValueError("Răspunsul trebuie să conțină o intenție sau un motiv de refuz")
        return self


class RuleIntentRequest(StrictModel):
    description: str = Field(min_length=1, max_length=1000)


class RuleIntent(StrictModel):
    kind: Literal["materials_horizon_review"] = "materials_horizon_review"
    trigger: Literal["stock_below_minimum"] = "stock_below_minimum"
    materials_horizon_days: Literal[7] = 7
    requires_manager_confirmation: Literal[True] = True


class RuleIntentResult(StrictModel):
    mode: Literal["simulated"] = "simulated"
    intent: RuleIntent | None = None
    unsupported_reason: str | None = None

    @model_validator(mode="after")
    def require_exactly_one_outcome(self):
        if (self.intent is None) == (self.unsupported_reason is None):
            raise ValueError("Răspunsul trebuie să conțină o intenție sau un motiv de refuz")
        return self
