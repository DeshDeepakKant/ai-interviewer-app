"""richer reports, the focus of each question, and claims that the code partly shows"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

EMPTY_LIST = sa.text("'[]'::jsonb")
LISTS = ("strengths", "improvements", "next_questions", "not_assessed")


def upgrade() -> None:
    op.add_column("reports", sa.Column("headline", sa.Text()))
    for name in LISTS:
        # The default fills the reports that exist already; the app always sets a value
        op.add_column(
            "reports",
            sa.Column(name, postgresql.JSONB(), server_default=EMPTY_LIST, nullable=False),
        )
        op.alter_column("reports", name, server_default=None)
    op.add_column("turns", sa.Column("focus", sa.String(length=32)))
    op.add_column("claims", sa.Column("note", sa.Text()))
    op.drop_constraint(op.f("ck_claims_status"), "claims", type_="check")
    op.create_check_constraint(
        op.f("ck_claims_status"), "claims", "status IN ('supported', 'partial', 'unverified')"
    )


def downgrade() -> None:
    op.execute("UPDATE claims SET status = 'unverified' WHERE status = 'partial'")
    op.drop_constraint(op.f("ck_claims_status"), "claims", type_="check")
    op.create_check_constraint(
        op.f("ck_claims_status"), "claims", "status IN ('supported', 'unverified')"
    )
    op.drop_column("claims", "note")
    op.drop_column("turns", "focus")
    for name in reversed(LISTS):
        op.drop_column("reports", name)
    op.drop_column("reports", "headline")
