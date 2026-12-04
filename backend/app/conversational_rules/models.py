from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import JSON, CheckConstraint, ForeignKey, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base, UTCDateTime, UUIDType, utcnow

JSONValue = JSON().with_variant(JSONB, "postgresql")


class ConversationalRuleProposal(Base):
    __tablename__ = "conversational_rule_proposals"
    id: Mapped[UUID] = mapped_column(UUIDType, primary_key=True, default=uuid4)
    clinic_id: Mapped[UUID] = mapped_column(ForeignKey("clinics.id", ondelete="RESTRICT"), nullable=False)
    created_by_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    client_request_id: Mapped[str] = mapped_column(String(36), nullable=False)
    request_signature: Mapped[str] = mapped_column(String(64), nullable=False)
    intent: Mapped[dict] = mapped_column(JSONValue, nullable=False)
    definition: Mapped[dict] = mapped_column(JSONValue, nullable=False)
    status: Mapped[str] = mapped_column(String(12), nullable=False, default="draft")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime(), default=utcnow, onupdate=utcnow, nullable=False)
    __table_args__ = (
        UniqueConstraint("clinic_id", "client_request_id", name="uq_conversation_rule_request"),
        CheckConstraint("status IN ('draft','approved')", name="ck_conversation_rule_status"),
    )
