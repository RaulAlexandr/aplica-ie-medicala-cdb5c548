"""Add a stable per-channel order for consent history."""
import sqlalchemy as sa

from alembic import op

revision = "t15_consent_order"
down_revision = "t26_feedback_campaigns"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("comm_consents", sa.Column("recorded_order", sa.Integer(), nullable=True))
    op.execute(sa.text("""
        WITH ranked AS (
            SELECT id, row_number() OVER (
                PARTITION BY clinic_id, patient_id, channel ORDER BY recorded_at, granted DESC, id
            ) AS sequence
            FROM comm_consents
        )
        UPDATE comm_consents AS consent
        SET recorded_order = ranked.sequence
        FROM ranked
        WHERE consent.id = ranked.id
    """))
    op.alter_column("comm_consents", "recorded_order", nullable=False, server_default="0")


def downgrade() -> None:
    op.drop_column("comm_consents", "recorded_order")
