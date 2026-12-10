"""Store revocable workspace sessions."""

import sqlalchemy as sa
from alembic import op

revision = "0007_access_sessions"
down_revision = "0006_note_thread_hubs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "access_sessions",
        sa.Column("token_digest", sa.String(64), primary_key=True),
        sa.Column("expires_at", sa.BigInteger(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("access_sessions")
