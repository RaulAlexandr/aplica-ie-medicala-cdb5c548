"""Persist conversational T25 proposals and material horizon configuration."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "t29_conversational_rules"
down_revision = "int9_merge_heads"
branch_labels = None
depends_on = None

UUID = postgresql.UUID(as_uuid=True)
JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")
TS = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "conversational_rule_proposals",
        sa.Column("id", UUID, primary_key=True),
        sa.Column("clinic_id", UUID, sa.ForeignKey("clinics.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("created_by_id", UUID, sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("client_request_id", sa.String(36), nullable=False),
        sa.Column("request_signature", sa.String(64), nullable=False),
        sa.Column("intent", JSON, nullable=False),
        sa.Column("definition", JSON, nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("created_at", TS, nullable=False),
        sa.Column("updated_at", TS, nullable=False),
        sa.UniqueConstraint("clinic_id", "client_request_id", name="uq_conversation_rule_request"),
        sa.CheckConstraint("status IN ('draft','approved')", name="ck_conversation_rule_status"),
    )
    op.add_column("automation_rules", sa.Column("conversational_proposal_id", UUID,
        sa.ForeignKey("conversational_rule_proposals.id", ondelete="RESTRICT"), nullable=True))
    op.create_unique_constraint("uq_automation_conversation_proposal", "automation_rules", ["conversational_proposal_id"])
    op.add_column("automation_rule_versions", sa.Column("trigger_config", JSON, nullable=True))


def downgrade() -> None:
    op.drop_column("automation_rule_versions", "trigger_config")
    op.drop_constraint("uq_automation_conversation_proposal", "automation_rules", type_="unique")
    op.drop_column("automation_rules", "conversational_proposal_id")
    op.drop_table("conversational_rule_proposals")
