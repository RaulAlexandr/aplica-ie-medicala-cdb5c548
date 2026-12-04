# AI-COMMON simulated v1 contract

This module is an offline, deterministic interface shared by T27, T28/T24 and
T29/T25. The only shipped provider is `SimulatedAIProvider`. It has no database,
file, OCR, network, SDK, or service access. It returns proposals/intent only;
the authorized domain service validates and performs any read or write.

## Provider selection and injection

`get_ai_provider()` returns a new simulated provider. A caller or test can pass
an implementation of the `AIProvider` protocol to `get_ai_provider(provider)`.
The protocol is synchronous and provider methods receive typed Pydantic models.
No provider receives a database session or a clinic/role authorization context.

Every result contains `mode: "simulated"` and either a typed proposal/intent or
`unsupported_reason`, never both. Unsupported is an ordinary explicit result,
not an empty guess. Provider exceptions remain exceptions for the calling
domain service to handle; they must not be converted into clinical facts.

## T27 clinical proposal

Input: `ClinicalEntryRequest(source, content)`.

`source.kind` is `text`, `dictation`, or `document`; `reference_id` and
`fingerprint` are optional provenance copied back unchanged. For document
sources, `content` can only be a text excerpt already supplied by the caller;
the simulator cannot open a document or perform OCR. Empty content is refused.

The simulator supports only explicit `note:`, `finding:`, `alert:`,
`diagnosis:`, or `treatment_plan:` prefixes followed by non-empty text. It
copies the text after the prefix unchanged. It does not infer a diagnosis,
extract a quote, assert that text came from a document, or validate clinical
correctness. Other text returns `unsupported_reason`.

The result's `ClinicalProposal` has `note_type` and `content`; it is not a T05
note and must not be persisted as one until the clinician edits/confirms it and
the T05 API validates it.

## T24 question interpretation

Input: `QuestionRequest(question)`. The deterministic form
`indicator:<T24 indicator key>` returns `QuestionIntent(kind="report_indicator",
indicator=..., requires_period=True)`. The allow-list is the T24 v1 indicators
in the typed `T24Indicator` contract. It returns no value, records, or patient
data. Free-form questions and unknown indicators are unsupported. The T28
server must obtain any result from the authorized T24 report endpoint and keep
its definitions, period, filters, and source with the response.

## T25 rule intent

Input: `RuleIntentRequest(description)`. Only the explicit phrase “Verifică
materialele pentru șapte zile” (including the exact ASCII/`7` variants in the
simulator) returns `RuleIntent(kind="materials_horizon_review",
trigger="stock_below_minimum", materials_horizon_days=7,
requires_manager_confirmation=True)`. This is an intent, not a T25 rule or
stock result. The server validates and converts it to the existing T25 rule
schema, keeps the seven-day horizon, previews it, and requires manager approval
before activation. No quantities or stock availability are generated.

## Trust boundaries

The provider output is untrusted input. It never chooses a clinic, actor,
patient, document, route, database operation, rule target, or permission. A
caller revalidates source ownership/fingerprint and access at read and at
confirmation time. Refusal, malformed output, or an exception must leave T05,
T24, and T25 state unchanged. The application must label the mode simulated
and require clinician/manager verification; this contract makes no claim of
real AI, transcription, or OCR quality.
