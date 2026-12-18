PRAGMA foreign_keys = ON;

CREATE TABLE branches (
    branch_id TEXT PRIMARY KEY,
    branch_name TEXT NOT NULL UNIQUE CHECK (branch_name <> ''),
    report_order INTEGER NOT NULL UNIQUE CHECK (report_order > 0)
) STRICT;

CREATE TABLE orders (
    order_id TEXT PRIMARY KEY,
    order_date TEXT NOT NULL,
    branch_id TEXT NOT NULL REFERENCES branches (branch_id)
) STRICT;

CREATE TABLE lines (
    order_id TEXT NOT NULL REFERENCES orders (order_id),
    line_id TEXT NOT NULL,
    description TEXT NOT NULL CHECK (description <> ''),
    sales_cents INTEGER NOT NULL CHECK (sales_cents > 0),
    cost_cents INTEGER NOT NULL CHECK (cost_cents >= 0),
    PRIMARY KEY (order_id, line_id)
) STRICT;

CREATE TABLE adjustments (
    event_id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL,
    line_id TEXT NOT NULL,
    posted_on TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('credit', 'return')),
    sales_reversal_cents INTEGER NOT NULL CHECK (sales_reversal_cents > 0),
    cost_reversal_cents INTEGER NOT NULL CHECK (cost_reversal_cents >= 0),
    FOREIGN KEY (order_id, line_id) REFERENCES lines (order_id, line_id)
) STRICT;

CREATE INDEX adjustments_by_line ON adjustments (order_id, line_id);
