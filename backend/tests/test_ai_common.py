from app.ai_common import (
    ClinicalEntryRequest,
    ClinicalSource,
    QuestionRequest,
    RuleIntentRequest,
    SimulatedAIProvider,
    get_ai_provider,
)


def test_clinical_proposal_echoes_only_explicit_structured_input():
    request = ClinicalEntryRequest(
        source=ClinicalSource(kind="dictation", reference_id="dictation-1"),
        content="finding: Sensibilitate declarată la rece.",
    )

    result = SimulatedAIProvider().propose_clinical_entry(request)

    assert result.mode == "simulated"
    assert result.source == request.source
    assert result.proposal is not None
    assert result.proposal.note_type == "finding"
    assert result.proposal.content == "Sensibilitate declarată la rece."
    assert result.unsupported_reason is None


def test_clinical_proposal_refuses_unstructured_and_document_extraction():
    provider = SimulatedAIProvider()
    unsupported_text = provider.propose_clinical_entry(ClinicalEntryRequest(
        source=ClinicalSource(kind="text"), content="Pacientul spune că îl doare.",
    ))
    unsupported_document = provider.propose_clinical_entry(ClinicalEntryRequest(
        source=ClinicalSource(kind="document", reference_id="document-1", fingerprint="sha256:abc"),
        content="",
    ))

    assert unsupported_text.proposal is None
    assert unsupported_text.unsupported_reason
    assert unsupported_document.proposal is None
    assert "OCR" in unsupported_document.unsupported_reason


def test_question_interpretation_returns_intent_not_report_values():
    provider = SimulatedAIProvider()
    supported = provider.interpret_question(QuestionRequest(question="indicator:appointments_total"))
    unsupported = provider.interpret_question(QuestionRequest(question="Câte programări au fost luna asta?"))

    assert supported.mode == "simulated"
    assert supported.intent is not None
    assert supported.intent.indicator == "appointments_total"
    assert supported.intent.requires_period is True
    assert not hasattr(supported.intent, "value")
    assert unsupported.intent is None
    assert unsupported.unsupported_reason


def test_rule_intent_preserves_seven_day_material_horizon_without_results():
    provider = SimulatedAIProvider()
    supported = provider.propose_rule_intent(RuleIntentRequest(
        description="Verifică materialele pentru șapte zile",
    ))
    unsupported = provider.propose_rule_intent(RuleIntentRequest(
        description="Spune-mi câte materiale avem în stoc",
    ))

    assert supported.mode == "simulated"
    assert supported.intent is not None
    assert supported.intent.materials_horizon_days == 7
    assert supported.intent.trigger == "stock_below_minimum"
    assert not hasattr(supported.intent, "quantity")
    assert unsupported.intent is None
    assert unsupported.unsupported_reason


def test_provider_can_be_injected_without_global_configuration():
    fake = SimulatedAIProvider()

    assert get_ai_provider(fake) is fake
    assert isinstance(get_ai_provider(), SimulatedAIProvider)
