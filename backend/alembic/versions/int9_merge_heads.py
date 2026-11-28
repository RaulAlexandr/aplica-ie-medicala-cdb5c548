"""Join the INT9 integration migration heads without schema operations."""

revision = "int9_merge_heads"
down_revision = (
    "pm_b1_merge",
    "t15_consent_order",
    "t31_imaging",
    "t32b_locations",
)
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
