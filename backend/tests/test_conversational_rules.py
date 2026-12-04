"""T29 conversational proposal, forecast, approval and isolation contracts."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import create_access_token
from app.automations.models import AutomationExecution, AutomationRule, AutomationRuleVersion
from app.collab.models import CollabTask
from app.conversational_rules.models import ConversationalRuleProposal
from app.database import Base, User, get_db
from app.main import app
from app.materials.models import MaterialRecipeVersion
from tests.test_materials import (
    add_appointment,
    add_plan_item,
    add_procedure,
    add_stock,
    register,
    save_recipe,
)


@pytest.fixture
async def env():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def override():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = override
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client, sessions
    finally:
        app.dependency_overrides.clear()
        await engine.dispose()


async def add_role(sessions, clinic_id, role):
    user = User(id=uuid4(), clinic_id=clinic_id, email=f"{role}-{uuid4().hex}@example.com",
                password_hash="unused", full_name=f"Utilizator {role}", role=role, is_active=True)
    async with sessions() as db:
        db.add(user)
        await db.commit()
    return {"Authorization": f"Bearer {create_access_token(user)}"}


async def propose(client, auth, request_id=None, description="Verifică materialele pentru șapte zile"):
    return await client.post("/api/conversational-rules/proposals", headers=auth, json={
        "description": description, "client_request_id": request_id or str(uuid4()),
    })


@pytest.mark.asyncio
async def test_conversation_is_a_draft_and_retry_is_idempotent_and_clinic_scoped(env):
    client, sessions = env
    manager = await register(client, email=f"manager-{uuid4().hex}@example.com")
    doctor = await add_role(sessions, manager["me"]["clinic_id"], "doctor")
    administrator = await add_role(sessions, manager["me"]["clinic_id"], "administrator")
    foreign = await register(client, email=f"foreign-{uuid4().hex}@example.com")
    request_id = str(uuid4())

    first = await propose(client, manager["auth"], request_id)
    retry = await propose(client, manager["auth"], request_id)
    assert first.status_code == 201, first.text
    assert retry.status_code == 200, retry.text
    assert retry.json()["id"] == first.json()["id"]
    assert first.json()["status"] == "draft"
    assert first.json()["intent"]["kind"] == "materials_horizon_review"
    assert first.json()["intent"]["materials_horizon_days"] == 7
    definition = first.json()["definition"]
    assert definition["trigger"] == "materials_horizon_review"
    assert definition["trigger_config"] == {"horizon_days": 7}
    assert definition["mode"] == "approval"
    admin_proposal = await propose(client, administrator, description="Verifică materialele pentru șapte zile")
    assert admin_proposal.status_code == 201, admin_proposal.text
    collision = await propose(client, manager["auth"], request_id, description="Altă intenție")
    assert collision.status_code == 409
    assert (await client.post(f"/api/conversational-rules/proposals/{first.json()['id']}/simulate", headers=doctor, json={})).status_code == 403
    assert (await client.post(f"/api/conversational-rules/proposals/{first.json()['id']}/approve", headers=doctor, json={})).status_code == 403
    assert (await client.get(f"/api/conversational-rules/proposals/{first.json()['id']}", headers=foreign["auth"])).status_code == 404
    unsupported = await propose(client, manager["auth"], description="Creează orice regulă care pare utilă")
    assert unsupported.status_code == 200 and unsupported.json()["status"] == "clarification"
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AutomationRule)) == 0
        assert await db.scalar(select(func.count()).select_from(ConversationalRuleProposal)) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("extra_fields", [False, True])
async def test_provider_result_is_revalidated_before_any_persistence(env, monkeypatch, extra_fields):
    client, sessions = env
    manager = await register(client, email=f"manager-{uuid4().hex}@example.com")
    import app.conversational_rules.router as conversational_router
    from app.ai_common.contracts import RuleIntent, RuleIntentResult

    class MalformedProvider:
        def propose_rule_intent(self, _request):
            if extra_fields:
                payload = RuleIntentResult(intent=RuleIntent()).model_dump()
                payload["intent"].update(route="/api/automations", sql="SELECT 1", role="administrator")
                return SimpleNamespace(model_dump=lambda: payload)
            intent = RuleIntent.model_construct(kind="free_action", trigger="materials_horizon_review",
                                                materials_horizon_days=365, requires_manager_confirmation=False)
            return RuleIntentResult.model_construct(mode="simulated", intent=intent, unsupported_reason=None)

    monkeypatch.setattr(conversational_router, "get_ai_provider", lambda: MalformedProvider())
    response = await propose(client, manager["auth"])
    assert response.status_code == 502
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AutomationRule)) == 0
        assert await db.scalar(select(func.count()).select_from(ConversationalRuleProposal)) == 0


@pytest.mark.asyncio
async def test_preview_uses_t18_for_exact_seven_local_days_without_writes(env, monkeypatch):
    client, sessions = env
    manager = await register(client, email=f"manager-{uuid4().hex}@example.com")
    now = datetime(2026, 11, 30, 22, 30, tzinfo=UTC)
    import app.automations.service as automation_service
    import app.materials.router as materials_router

    monkeypatch.setattr(automation_service, "utcnow", lambda: now)
    monkeypatch.setattr(materials_router, "utcnow", lambda: now)
    procedure_id = await add_procedure(client, manager["auth"], "Procedură pentru prognoză fictivă")
    stock = await add_stock(client, manager["auth"], quantity="1")
    recipe = await save_recipe(client, manager["auth"], procedure_id, 0, [
        {"item_id": stock["item_id"], "estimated_quantity": "4"},
    ])
    assert recipe.status_code == 201, recipe.text
    day_seven = await add_appointment(client, manager, starts_at="2026-12-07T09:00:00+02:00")
    day_eight = await add_appointment(client, manager, starts_at="2026-12-08T09:00:00+02:00")
    await add_plan_item(sessions, manager, procedure_id, day_seven)
    await add_plan_item(sessions, manager, procedure_id, day_eight)
    proposal = await propose(client, manager["auth"])
    assert proposal.status_code == 201, proposal.text

    preview = await client.post(f"/api/conversational-rules/proposals/{proposal.json()['id']}/simulate",
                                headers=manager["auth"], json={})
    assert preview.status_code == 200, preview.text
    result = preview.json()
    assert result["mode"] == "simulated"
    assert result["horizon_days"] == 7
    assert result["from_date"] == "2026-12-01" and result["to_date"] == "2026-12-07"
    assert result["matches"] == 1
    assert result["items"][0]["item_id"] == stock["item_id"]
    assert result["items"][0]["needed"] == "4.000"
    assert result["items"][0]["shortage"] == "3.000"
    foreign = await register(client, email=f"foreign-{uuid4().hex}@example.com")
    foreign_proposal = await propose(client, foreign["auth"])
    foreign_preview = await client.post(
        f"/api/conversational-rules/proposals/{foreign_proposal.json()['id']}/simulate",
        headers=foreign["auth"], json={},
    )
    assert foreign_preview.status_code == 200 and foreign_preview.json()["items"] == []
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AutomationExecution)) == 0
        assert await db.scalar(select(func.count()).select_from(CollabTask)) == 0
        assert await db.scalar(select(func.count()).select_from(AutomationRuleVersion)) == 0
        assert await db.scalar(select(func.count()).select_from(AutomationRule)) == 0

    receipt = await client.post("/api/inventory/movements/receipt", headers=manager["auth"], json={
        "item_id": stock["item_id"], "lot_id": stock["lot_id"], "location_id": stock["location_id"],
        "quantity": "20", "client_request_id": str(uuid4()),
    })
    assert receipt.status_code == 201, receipt.text
    no_deficit = await client.post(f"/api/conversational-rules/proposals/{proposal.json()['id']}/simulate",
                                   headers=manager["auth"], json={})
    assert no_deficit.status_code == 200 and no_deficit.json()["matches"] == 0


@pytest.mark.asyncio
async def test_approval_creates_one_inactive_t25_rule_and_evaluation_does_not_duplicate(env, monkeypatch):
    client, sessions = env
    manager = await register(client, email=f"manager-{uuid4().hex}@example.com")
    now = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
    import app.automations.service as automation_service
    import app.materials.router as materials_router

    monkeypatch.setattr(automation_service, "utcnow", lambda: now)
    monkeypatch.setattr(materials_router, "utcnow", lambda: now)
    procedure_id = await add_procedure(client, manager["auth"], "Procedură pentru aprobare fictivă")
    stock = await add_stock(client, manager["auth"], quantity="1")
    recipe = await save_recipe(client, manager["auth"], procedure_id, 0, [
        {"item_id": stock["item_id"], "estimated_quantity": "3"},
    ])
    assert recipe.status_code == 201, recipe.text
    appointment_id = await add_appointment(client, manager, starts_at="2026-12-03T09:00:00+02:00")
    await add_plan_item(sessions, manager, procedure_id, appointment_id)
    proposal = await propose(client, manager["auth"])
    assert proposal.status_code == 201, proposal.text
    proposal_id = proposal.json()["id"]
    edited = await client.put(f"/api/conversational-rules/proposals/{proposal_id}", headers=manager["auth"], json={
        **proposal.json()["definition"], "mode": "automatic",
    })
    assert edited.status_code == 200, edited.text
    approval = await client.post(f"/api/conversational-rules/proposals/{proposal_id}/approve",
                                 headers=manager["auth"], json={})
    retry = await client.post(f"/api/conversational-rules/proposals/{proposal_id}/approve",
                              headers=manager["auth"], json={})
    assert approval.status_code == retry.status_code == 200
    assert approval.json()["id"] == retry.json()["id"]
    assert approval.json()["active"] is False
    assert approval.json()["trigger"] == "materials_horizon_review"
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AutomationRule)) == 1
        assert await db.scalar(select(func.count()).select_from(MaterialRecipeVersion)) == 1

    activated = await client.post(f"/api/automations/{approval.json()['id']}/activate",
                                  headers=manager["auth"], json={"start_at": now.isoformat()})
    assert activated.status_code == 200, activated.text
    first = await client.post("/api/automations/evaluate", headers=manager["auth"])
    second = await client.post("/api/automations/evaluate", headers=manager["auth"])
    assert first.status_code == second.status_code == 200
    assert first.json()["created"] == 1 and second.json()["created"] == 0
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AutomationExecution)) == 1
        assert await db.scalar(select(func.count()).select_from(CollabTask)) == 1
    stopped = await client.post(f"/api/automations/{approval.json()['id']}/stop", headers=manager["auth"])
    assert stopped.status_code == 200
    assert (await client.post("/api/automations/evaluate", headers=manager["auth"])).json()["created"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("role", ["clinic_manager", "administrator", "doctor", "assistant", "reception"])
async def test_proposal_lifecycle_permissions_for_each_staff_role(env, role):
    client, sessions = env
    manager = await register(client)
    auth = await add_role(sessions, manager["me"]["clinic_id"], role)
    original = (await propose(client, manager["auth"])).json()
    path = f"/api/conversational-rules/proposals/{original['id']}"
    allowed = role in {"clinic_manager", "administrator"}

    assert (await propose(client, auth)).status_code == (201 if allowed else 403)
    assert (await client.get(path, headers=auth)).status_code == (200 if allowed else 403)
    for method, suffix, body in (
        ("PUT", "", {**original["definition"], "name": "Necesar clinică"}),
        ("POST", "/simulate", {}),
        ("POST", "/approve", {}),
    ):
        result = await client.request(method, path + suffix, headers=auth, json=body)
        assert result.status_code == (200 if allowed else 403), result.text
    if allowed:
        rule = result.json()
        assert rule["active"] is False
        assert rule["name"] == "Necesar clinică"
        for action in ("activate", "stop"):
            result = await client.post(f"/api/automations/{rule['id']}/{action}", headers=auth, json={})
            assert result.status_code == 200
            assert result.json()["active"] is (action == "activate")
        edit = await client.put(path, headers=auth, json=original["definition"])
        assert edit.status_code == 409


@pytest.mark.asyncio
async def test_other_clinic_cannot_change_preview_or_approve_proposal(env):
    client, _ = env
    manager = await register(client)
    foreign = await register(client, email="foreign@example.com")
    request_id = str(uuid4())
    original = (await propose(client, manager["auth"], request_id)).json()
    independent = await propose(client, foreign["auth"], request_id)
    assert independent.status_code == 201 and independent.json()["id"] != original["id"]
    path = f"/api/conversational-rules/proposals/{original['id']}"
    for method, suffix, body in (
        ("GET", "", None), ("PUT", "", original["definition"]),
        ("POST", "/simulate", {}), ("POST", "/approve", {}),
    ):
        assert (await client.request(method, path + suffix, headers=foreign["auth"], json=body)).status_code == 404
    assert (await client.get(path, headers=manager["auth"])).json() == original
    rule = (await client.post(path + "/approve", headers=manager["auth"], json={})).json()
    rule_path = f"/api/automations/{rule['id']}"
    for action, body in (("activate", {}), ("stop", {}), ("simulate", {"days": 30})):
        assert (await client.post(f"{rule_path}/{action}", headers=foreign["auth"], json=body)).status_code == 404
    assert (await client.get(rule_path + "/executions", headers=foreign["auth"])).status_code == 404


@pytest.mark.asyncio
async def test_invalid_definition_and_unsupported_requests_leave_no_approved_rule(env):
    client, _ = env
    manager = await register(client)
    foreign = await register(client, email="foreign@example.com")
    auth = manager["auth"]
    for description in ("Verifică materialele", "Verifică materialele pentru 8 zile", "   "):
        response = await propose(client, auth, description=description)
        assert response.status_code == 200 and response.json()["status"] == "clarification"
        assert "id" not in response.json()
    proposal = (await propose(client, auth)).json()
    path = f"/api/conversational-rules/proposals/{proposal['id']}"
    definition = proposal["definition"]
    for patch in (
        {"trigger_config": {}},
        {"trigger_config": {"horizon_days": "7"}},
        {"trigger_config": {"horizon_days": 7.0}},
        {"trigger_config": {"horizon_days": True}},
        {"trigger_config": {"horizon_days": 8}},
        {"conditions": [{"field": "days", "operator": "eq", "value": 7}]},
        {"trigger": "stock_below_minimum", "trigger_config": {}},
        {"action": {**definition["action"], "target_type": "user", "target_value": foreign["me"]["id"]}},
        {"action": {**definition["action"], "target_value": "superuser"}},
        {"clinic_id": foreign["me"]["clinic_id"]},
    ):
        response = await client.put(path, headers=auth, json={**definition, **patch})
        assert response.status_code == 422, response.text
    assert (await client.get(path, headers=auth)).json() == proposal
    assert (await client.get("/api/automations", headers=auth)).json() == []


@pytest.fixture
async def material_deficit(env, monkeypatch):
    from app.automations import service as automation_service
    from app.materials import router as materials_router

    client, sessions = env
    manager = await register(client)
    now = datetime(2026, 12, 1, 8, tzinfo=UTC)
    monkeypatch.setattr(automation_service, "utcnow", lambda: now)
    monkeypatch.setattr(materials_router, "utcnow", lambda: now)
    procedure = await add_procedure(client, manager["auth"])
    stock = await add_stock(client, manager["auth"], quantity="1")
    recipe = await save_recipe(client, manager["auth"], procedure, 0, [
        {"item_id": stock["item_id"], "estimated_quantity": "3"},
    ])
    assert recipe.status_code == 201, recipe.text
    appointment = await add_appointment(client, manager)
    await add_plan_item(sessions, manager, procedure, appointment)
    return client, sessions, manager["auth"], now, stock["item_id"]


@pytest.mark.asyncio
async def test_t25_editor_and_saved_rule_simulation_keep_the_event_response_contract(material_deficit):
    client, sessions, auth, _, item_id = material_deficit
    proposal = (await propose(client, auth)).json()
    path = f"/api/conversational-rules/proposals/{proposal['id']}"
    preview = (await client.post(path + "/simulate", headers=auth, json={})).json()
    rule = (await client.post(path + "/approve", headers=auth, json={})).json()
    unsaved = await client.post("/api/automations/simulate", headers=auth, json={
        **proposal["definition"], "days": 30,
    })
    saved = await client.post(f"/api/automations/{rule['id']}/simulate", headers=auth, json={"days": 30})
    assert unsaved.status_code == saved.status_code == 200
    assert unsaved.json() == saved.json()
    result = saved.json()
    assert result["days"] == preview["horizon_days"] == 7
    assert result["matches"] == preview["matches"] == 1
    assert result["events"][0]["event_id"] == f"{item_id}:2026-12-01"
    assert result["events"][0]["title"] == preview["items"][0]["title"]
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(AutomationExecution)) == 0
        assert await db.scalar(select(func.count()).select_from(CollabTask)) == 0


@pytest.mark.asyncio
async def test_material_rule_waits_for_explicit_activation_and_configured_start(material_deficit, monkeypatch):
    from app.automations import service as automation_service

    client, sessions, auth, now, _ = material_deficit
    proposal = (await propose(client, auth)).json()
    path = f"/api/conversational-rules/proposals/{proposal['id']}"
    evaluate = "/api/automations/evaluate"
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    rule = (await client.post(path + "/approve", headers=auth, json={})).json()
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    rule_path = f"/api/automations/{rule['id']}"
    start = now + timedelta(hours=1)
    activated = await client.post(rule_path + "/activate", headers=auth, json={"start_at": start.isoformat()})
    assert activated.status_code == 200
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    monkeypatch.setattr(automation_service, "utcnow", lambda: start)
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 1
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    runs = (await client.get(rule_path + "/executions", headers=auth)).json()
    assert len(runs) == 1 and runs[0]["status"] == "pending_approval"
    assert (await client.post(rule_path + "/stop", headers=auth)).json()["active"] is False
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    stopped = (await client.get(rule_path + "/executions", headers=auth)).json()
    assert len(stopped) == 1 and stopped[0]["status"] == "stopped"
    decision = await client.post(
        f"/api/automations/executions/{runs[0]['id']}/decision", headers=auth, json={"decision": "approve"},
    )
    assert decision.status_code == 409
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(CollabTask)) == 0


@pytest.mark.asyncio
async def test_material_automation_retries_failed_action_without_duplicate_task(material_deficit, monkeypatch):
    from app.automations import service as automation_service

    client, sessions, auth, now, _ = material_deficit
    proposal = (await propose(client, auth)).json()
    path = f"/api/conversational-rules/proposals/{proposal['id']}"
    edited = await client.put(path, headers=auth, json={**proposal["definition"], "mode": "automatic"})
    assert edited.status_code == 200
    rule = (await client.post(path + "/approve", headers=auth, json={})).json()
    assert rule["active"] is False
    rule_path = f"/api/automations/{rule['id']}"
    activated = await client.post(rule_path + "/activate", headers=auth, json={"start_at": now.isoformat()})
    assert activated.status_code == 200

    create_task_action = automation_service.create_task_action

    async def fail_once(*args):
        await create_task_action(*args)
        raise RuntimeError("Eroare temporară fictivă după scriere")

    monkeypatch.setattr(automation_service, "create_task_action", fail_once)
    evaluate = "/api/automations/evaluate"
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 1
    runs = (await client.get(rule_path + "/executions", headers=auth)).json()
    assert len(runs) == 1 and runs[0]["status"] == "failed_retryable"
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(CollabTask)) == 0

    monkeypatch.setattr(automation_service, "create_task_action", create_task_action)
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    assert (await client.post(evaluate, headers=auth)).json()["created"] == 0
    retried = (await client.get(rule_path + "/executions", headers=auth)).json()
    assert len(retried) == 1
    assert retried[0]["id"] == runs[0]["id"]
    assert retried[0]["status"] == "succeeded" and retried[0]["attempt_count"] == 2
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(CollabTask)) == 1


@pytest.mark.asyncio
async def test_proposal_retry_recovers_after_unique_constraint_rollback(env, monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession

    client, _ = env
    manager = await register(client)
    request_id = str(uuid4())
    original = await propose(client, manager["auth"], request_id)
    assert original.status_code == 201
    scalar = AsyncSession.scalar
    missed_lookup = False

    async def lookup_before_competing_commit(db, statement, *args, **kwargs):
        nonlocal missed_lookup
        if not missed_lookup and statement.column_descriptions[0].get("entity") is ConversationalRuleProposal:
            missed_lookup = True
            return None
        return await scalar(db, statement, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "scalar", lookup_before_competing_commit)
    retry = await propose(client, manager["auth"], request_id)
    assert missed_lookup
    assert retry.status_code == 200 and retry.json() == original.json()


@pytest.mark.asyncio
async def test_approval_retry_recovers_after_unique_constraint_rollback(env, monkeypatch):
    from sqlalchemy.ext.asyncio import AsyncSession
    from sqlalchemy.orm.attributes import set_committed_value

    client, _ = env
    manager = await register(client)
    proposal = (await propose(client, manager["auth"])).json()
    path = f"/api/conversational-rules/proposals/{proposal['id']}/approve"
    original = await client.post(path, headers=manager["auth"], json={})
    assert original.status_code == 200
    scalar = AsyncSession.scalar
    stale_lookup = False

    async def lookup_before_competing_commit(db, statement, *args, **kwargs):
        nonlocal stale_lookup
        row = await scalar(db, statement, *args, **kwargs)
        if isinstance(row, ConversationalRuleProposal) and not stale_lookup:
            stale_lookup = True
            set_committed_value(row, "status", "draft")
        return row

    monkeypatch.setattr(AsyncSession, "scalar", lookup_before_competing_commit)
    retry = await client.post(path, headers=manager["auth"], json={})
    assert stale_lookup
    assert retry.status_code == 200 and retry.json() == original.json()
