"""Validate whole CSV snapshots in SQLite, then atomically publish the offline dashboard data."""

import argparse
import csv
from contextlib import closing
from datetime import date
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile

ROOT = Path(__file__).resolve().parent
CHECKPOINTS = (
    ("original", "Original extract", "2026-06-01"),
    ("attributed", "Attribution corrected", "2026-06-02"),
    ("current", "Latest validated", "2026-06-04"),
)
TABLE_FIELDS = {
    "branches": ("branch_id", "branch_name", "report_order"),
    "orders": ("order_id", "order_date", "branch_id"),
    "lines": ("order_id", "line_id", "description", "sales_cents", "cost_cents"),
    "adjustments": ("event_id", "order_id", "line_id", "posted_on", "kind", "sales_reversal_cents", "cost_reversal_cents"),
}
ID_FORMATS = {"branch_id": "[A-Z]{3}", "order_id": "FL-[0-9]{4}", "line_id": "[0-9]{2}", "event_id": "(?:RT|CR)-[0-9]{4}"}


def field_value(key, text, cutoff):
    if not text or text != text.strip():
        raise ValueError(f"{key} must be nonempty with no edge spaces")
    if key in ID_FORMATS and not re.fullmatch(ID_FORMATS[key], text):
        raise ValueError(f"{key} does not match its identifier format")
    if key in ("order_date", "posted_on"):
        canonical = date.fromisoformat(text).isoformat()
        if text != canonical or canonical > cutoff:
            raise ValueError(f"{key} must be ISO YYYY-MM-DD on or before {cutoff}")
    if key.endswith("_cents") or key == "report_order":
        if not re.fullmatch(r"0|[1-9][0-9]{0,8}", text):
            raise ValueError(f"{key} must be a nonnegative integer")
        return int(text)
    return text


def load_table(db, table, path, cutoff):
    contents = path.read_bytes()
    data = csv.reader(io.StringIO(contents.decode("utf-8-sig"), newline=""), strict=True)
    fields = TABLE_FIELDS[table]
    if next(data, None) != list(fields):
        raise ValueError(f"{path.name}: unexpected columns")
    statement = f"INSERT INTO {table} VALUES ({', '.join('?' for _ in fields)})"
    count = 0
    for row in data:
        try:
            if len(row) != len(fields):
                raise ValueError("incorrect field count")
            values = [field_value(key, value, cutoff) for key, value in zip(fields, row)]
            db.execute(statement, values)
        except (ValueError, sqlite3.IntegrityError) as error:
            raise ValueError(f"{path.name}:{data.line_num}: {error}") from error
        count += 1
    if not count and table != "adjustments":
        raise ValueError(f"{path.name}: expected at least one data row")
    return {"name": path.name, "records": count, "sha256": hashlib.sha256(contents).hexdigest()}


def rows(db, query):
    return [dict(record) for record in db.execute(query)]


def verify_staging(db):
    missing = db.execute("""
        SELECT order_id FROM orders WHERE NOT EXISTS (
            SELECT 1 FROM lines WHERE lines.order_id = orders.order_id
        )
    """).fetchone()
    if missing:
        raise ValueError(f"order {missing['order_id']} has no lines")
    early = db.execute("""
        SELECT event_id FROM adjustments JOIN orders USING (order_id)
        WHERE posted_on < order_date
    """).fetchone()
    if early:
        raise ValueError(f"adjustment {early['event_id']} predates its order")
    reversal = db.execute("""
        SELECT order_id, line_id FROM line_margin
        WHERE sales_reversed_cents > sales_cents OR cost_reversed_cents > cost_cents
    """).fetchone()
    if reversal:
        raise ValueError(f"reversals exceed source for {reversal['order_id']} line {reversal['line_id']}")


def group_by(records, field):
    grouped = {}
    for record in records:
        grouped.setdefault(record[field], []).append(record)
    return grouped


def load_checkpoint(sample, name, label, cutoff):
    with closing(sqlite3.connect(":memory:")) as db:
        db.row_factory = sqlite3.Row
        db.executescript((ROOT / "sql/schema.sql").read_text(encoding="utf-8"))
        db.executescript((ROOT / "sql/report.sql").read_text(encoding="utf-8"))
        sources = {}
        for table in TABLE_FIELDS:
            directory = sample if table in {"branches", "lines"} else sample / name
            sources[table] = load_table(db, table, directory / f"{table}.csv", cutoff)
        verify_staging(db)

        branches = rows(db, "SELECT branch_id, branch_name FROM branches ORDER BY report_order")
        orders = rows(db, "SELECT * FROM order_margin ORDER BY order_date, order_id")
        lines = group_by(rows(db, "SELECT * FROM line_margin ORDER BY order_id, line_id"), "order_id")
        events = group_by(rows(db, "SELECT * FROM adjustments ORDER BY posted_on, event_id"), "order_id")
        for order in orders:
            order["lines"] = lines[order["order_id"]]
            order["adjustments"] = events.get(order["order_id"], [])
        branch_months = rows(db, "SELECT * FROM branch_margin ORDER BY period, report_order")
        company_months = rows(db, "SELECT * FROM company_margin ORDER BY period")
    return {
        "id": name, "label": label, "cutoff": cutoff, "sources": sources, "branches": branches,
        "orders": orders, "branch_months": branch_months, "company_months": company_months,
    }


def compare_checkpoints(before, after):
    old_orders = {item["order_id"]: item for item in before["orders"]}
    old_events = {event["event_id"] for order in before["orders"] for event in order["adjustments"]}
    moves = []
    late_events = []
    for order in after["orders"]:
        prior_order = old_orders.get(order["order_id"])
        if prior_order and prior_order["branch_id"] != order["branch_id"]:
            moves.append({
                "order_id": order["order_id"], "period": order["period"],
                "from_branch": prior_order["branch_id"], "to_branch": order["branch_id"],
                "net_sales_cents": order["net_sales_cents"], "gross_profit_cents": order["gross_profit_cents"],
            })
        for event in order["adjustments"]:
            if event["event_id"] not in old_events and event["posted_on"][:7] > order["period"]:
                late_events.append({
                    **event, "period": order["period"], "branch_id": order["branch_id"],
                    "gross_profit_change_cents": event["cost_reversal_cents"] - event["sales_reversal_cents"],
                })
    return {"before": before["id"], "after": after["id"], "moves": moves, "late_events": late_events}


def dashboard_payload(sample, through):
    points = []
    for name, label, cutoff in CHECKPOINTS:
        try:
            points.append(load_checkpoint(sample, name, label, cutoff))
        except (OSError, ValueError, csv.Error, sqlite3.Error) as error:
            raise ValueError(f"{name}: {error}") from error
        if name == through:
            break
    payload = {
        "schema_version": 1, "currency": "USD", "monetary_unit": "integer cents",
        "target_margin_basis_points": 2700, "current_id": points[-1]["id"], "snapshots": points,
        "changes": [compare_checkpoints(before, after) for before, after in zip(points, points[1:])],
    }
    canonical = json.dumps(payload, sort_keys=True, ensure_ascii=True, separators=(",", ":"))
    payload["revision"] = hashlib.sha256(canonical.encode("ascii")).hexdigest()
    return payload


def publish(sample, through, output):
    sample, output = sample.resolve(), output.resolve()
    if output.is_relative_to(sample):
        raise ValueError("published output must stay outside the source tree")
    payload = dashboard_payload(sample, through)
    data = ("window.BRANCH_MARGIN_DATA = " + json.dumps(payload, sort_keys=True, ensure_ascii=True, separators=(",", ":")) + ";\n").encode("ascii")
    if output.is_file() and output.read_bytes() == data:
        return "unchanged", payload
    output.parent.mkdir(parents=True, exist_ok=True)
    # The temp file shares the destination filesystem so replace is atomic.
    staged = None
    try:
        with tempfile.NamedTemporaryFile(dir=output.parent, prefix=".snapshot-", delete=False) as target:
            staged = Path(target.name)
            target.write(data)
            target.flush()
            os.fsync(target.fileno())
        os.replace(staged, output)
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)
    return "published", payload


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sample", default=ROOT / "sample", type=Path)
    parser.add_argument("--through", choices=tuple(name for name, _, _ in CHECKPOINTS), default="current")
    parser.add_argument("--output", default=ROOT / "evidence/snapshot.js", type=Path)
    args = parser.parse_args()
    try:
        result, payload = publish(args.sample, args.through, args.output)
    except (OSError, ValueError) as error:
        parser.exit(1, f"Refresh rejected: {error}\n")
    print(f"{result} {payload['current_id']} {payload['revision']}")


if __name__ == "__main__":
    main()
