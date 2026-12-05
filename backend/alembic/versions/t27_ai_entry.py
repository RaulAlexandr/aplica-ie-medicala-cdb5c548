"""Persist simulated clinical entry proposals and their T05 draft notes."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "t27_ai_entry"
down_revision = "int9_merge_heads"
branch_labels = None
depends_on = None

UUID = postgresql.UUID(as_uuid=True)
TS = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "ai_entry_proposals",
        sa.Column("id", UUID, primary_key=True),
        sa.Column("clinic_id", UUID, sa.ForeignKey("clinics.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("patient_id", UUID, sa.ForeignKey("patients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("appointment_id", UUID, sa.ForeignKey("appointments.id", ondelete="CASCADE")),
        sa.Column("author_id", UUID, sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("source_kind", sa.String(20), nullable=False),
        sa.Column("source_document_id", UUID, sa.ForeignKey("clinical_documents.id", ondelete="RESTRICT")),
        sa.Column("source_fingerprint", sa.String(128), nullable=False),
        sa.Column("source_text", sa.Text(), nullable=False),
        sa.Column("note_type", sa.String(30), nullable=False),
        sa.Column("proposed_content", sa.Text(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False, server_default="proposed"),
        sa.Column("created_at", TS, nullable=False),
        sa.Column("discarded_at", TS),
        sa.CheckConstraint("source_kind IN ('text', 'dictation', 'document')", name="ck_ai_entry_source_kind"),
        sa.CheckConstraint("status IN ('proposed', 'confirmed', 'discarded')", name="ck_ai_entry_status"),
        sa.CheckConstraint("(source_kind = 'document') = (source_document_id IS NOT NULL)", name="ck_ai_entry_document_source"),
    )
    op.create_index("ix_ai_entry_author_patient", "ai_entry_proposals", ["clinic_id", "patient_id", "author_id", "created_at"])
    op.add_column("clinical_notes", sa.Column("source_ai_entry_id", UUID, nullable=True))
    op.create_foreign_key("fk_clinical_notes_ai_entry", "clinical_notes", "ai_entry_proposals", ["source_ai_entry_id"], ["id"], ondelete="RESTRICT")
    op.create_unique_constraint("uq_clinical_notes_ai_entry", "clinical_notes", ["source_ai_entry_id"])


def downgrade() -> None:
    op.execute("DO $$ BEGIN IF EXISTS (SELECT 1 FROM ai_entry_proposals) THEN "
               "RAISE EXCEPTION 'Remove AI entry proposals before downgrading t27_ai_entry'; "
               "END IF; END $$")
    op.drop_constraint("uq_clinical_notes_ai_entry", "clinical_notes", type_="unique")
    op.drop_constraint("fk_clinical_notes_ai_entry", "clinical_notes", type_="foreignkey")
    op.drop_column("clinical_notes", "source_ai_entry_id")
    op.drop_index("ix_ai_entry_author_patient", table_name="ai_entry_proposals")
    op.drop_table("ai_entry_proposals")
