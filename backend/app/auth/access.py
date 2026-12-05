"""F15: per-person access toggles. They only restrict what the role already allows; missing row = ON."""
from contextvars import ContextVar

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import StaffAccessOverride, User

MANAGEMENT = ("clinic_manager", "administrator")
_ALL = (*MANAGEMENT, "doctor", "assistant", "reception")
# Who has each domain today (mirrors the App.tsx menu and the backend role checks).
DOMAIN_ROLES: dict[str, tuple[str, ...]] = {
    "patients": _ALL, "appointments": _ALL, "procedures": _ALL, "team": _ALL, "equipment": _ALL,
    "inventory": _ALL, "materials": _ALL, "cabinet_ready": _ALL, "clinical_record": _ALL,
    "waitlist": (*MANAGEMENT, "reception", "assistant"),
    "sterilization": (*MANAGEMENT, "assistant", "doctor"),
    "finance": (*MANAGEMENT, "reception"),
    "portal_requests": (*MANAGEMENT, "reception"),
    "feedback": (*MANAGEMENT, "doctor"),
    "odontogram": (*MANAGEMENT, "doctor"), "periodontal": (*MANAGEMENT, "doctor"),
    "treatment_plans": (*MANAGEMENT, "doctor"), "documents": (*MANAGEMENT, "doctor"),
    **{key: MANAGEMENT for key in ("reports", "estimates", "manager_assistant", "comms", "access_log", "automations", "import_export")},
}
MEDICAL_KEYS = ("medical_alerts", "patient_medical", "procedure_details")
LOCKED: dict[str, tuple[str, ...]] = {"doctor": ("medical_alerts",)}  # patient safety

# Effective access of the staff user serving the current request; None outside staff requests (full view).
current_access: ContextVar[dict | None] = ContextVar("current_access", default=None)


def role_domains(role: str) -> list[str]:
    return [key for key, roles in DOMAIN_ROLES.items() if role in roles]


def locked_keys(role: str) -> list[str]:
    return list(LOCKED.get(role, ()))


def build_access(role: str, off: set[str]) -> dict:
    off = off - set(locked_keys(role))
    return {"domains": {key: key not in off for key in role_domains(role)},
            "medical": {key: key not in off for key in MEDICAL_KEYS}}


async def off_keys(db: AsyncSession, user: User) -> set[str]:
    if user.role in MANAGEMENT:
        return set()
    return set(await db.scalars(select(StaffAccessOverride.key).where(
        StaffAccessOverride.clinic_id == user.clinic_id, StaffAccessOverride.user_id == user.id)))


async def load_access(db: AsyncSession, user: User) -> dict:
    return build_access(user.role, await off_keys(db, user))


def medical_allowed(key: str) -> bool:
    access = current_access.get()
    return access is None or access["medical"].get(key, True)
