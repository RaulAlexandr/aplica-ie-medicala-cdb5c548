"""F15: per-person access overrides; only switched-off keys are stored, so no backfill."""
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

from alembic import op

revision = "f15_staff_access"
down_revision = "int10_merge_heads"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "staff_access_overrides",
        sa.Column("id", UUID, primary_key=True),
        sa.Column("clinic_id", UUID, sa.ForeignKey("clinics.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("user_id", UUID, sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("key", sa.String(40), nullable=False),
        sa.Column("allowed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.UniqueConstraint("clinic_id", "user_id", "key", name="uq_staff_access_override"),
        sa.CheckConstraint("NOT allowed", name="ck_staff_access_override_off"),
    )


def downgrade() -> None:
    op.drop_table("staff_access_overrides")
