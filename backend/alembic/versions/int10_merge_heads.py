"""Join the INT10 integration migration heads without schema operations."""

revision = "int10_merge_heads"
down_revision = ("t27_ai_entry", "t29_conversational_rules")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
