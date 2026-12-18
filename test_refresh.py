"""Independent controls for exact cent totals, staging and publication."""

import csv
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from refresh import ROOT, dashboard_payload, publish


SAMPLE = ROOT / "sample"
# Independently tallied April and May orders. Values are sales, cost, profit,
# returned/credited sales, order count. No report output is used as an answer key.
APRIL = {
    "HBR": (1050000, 733000, 317000, 0, 2),
    "RDG": (1130000, 847000, 283000, 0, 2),
    "MKT": (1171000, 796000, 375000, 0, 2),
    "ORC": (1311000, 929000, 382000, 16000, 2),
    "MIL": (1256000, 842000, 414000, 0, 2),
}
MAY_CURRENT = {
    "HBR": (480000, 360000, 120000, 0, 1),
    "RDG": (1860000, 1360000, 500000, 0, 3),
    "MKT": (1195000, 842000, 353000, 105000, 2),
    "ORC": (1430000, 972000, 458000, 0, 2),
    "MIL": (1245000, 860000, 385000, 0, 2),
}
KEYS = ("net_sales_cents", "net_cost_cents", "gross_profit_cents", "sales_reversed_cents", "order_count")


def metrics(record):
    return tuple(record[key] for key in KEYS)


def month_at(snapshot, period, branch=None):
    rows = snapshot["company_months"] if branch is None else snapshot["branch_months"]
    return next(row for row in rows if row["period"] == period and (branch is None or row["branch_id"] == branch))


def order_at(snapshot, order_id):
    return next(row for row in snapshot["orders"] if row["order_id"] == order_id)


class TestMargin(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.payload = dashboard_payload(SAMPLE, "current")

    def temp(self):
        directory = tempfile.TemporaryDirectory(prefix="branch-margin-")
        self.addCleanup(directory.cleanup)
        return Path(directory.name)

    def copy_sources(self):
        directory = self.temp()
        sample = directory / "sample"
        shutil.copytree(SAMPLE, sample)
        return directory, sample

    def test_literal_controls_reconcile_two_months_and_all_five_branches(self):
        final = self.payload["snapshots"][-1]
        self.assertEqual(10, len(final["branch_months"]))
        for period, expected in (("2026-04", APRIL), ("2026-05", MAY_CURRENT)):
            for branch, result in expected.items():
                with self.subTest(period=period, branch=branch):
                    self.assertEqual(result, metrics(month_at(final, period, branch)))
        self.assertEqual((5918000, 4147000, 1771000, 16000, 10), metrics(month_at(final, "2026-04")))
        self.assertEqual((6210000, 4394000, 1816000, 105000, 10), metrics(month_at(final, "2026-05")))

    def test_original_csv_source_digests_and_row_counts(self):
        for name, stage in enumerate(self.payload["snapshots"]):
            for table, evidence in stage["sources"].items():
                parent = SAMPLE if table in ("branches", "lines") else SAMPLE / stage["id"]
                path = parent / (table + ".csv")
                self.assertEqual(evidence["sha256"], hashlib.sha256(path.read_bytes()).hexdigest())
                with path.open(newline="", encoding="utf-8") as stream:
                    self.assertEqual(evidence["records"], sum(1 for _ in csv.DictReader(stream)))
            self.assertEqual([5, 20, 40, 3 if name < 2 else 4], [stage["sources"][table]["records"]
                             for table in ("branches", "orders", "lines", "adjustments")])
            self.assertEqual(20, len(stage["orders"]))
            self.assertEqual(40, sum(len(row["lines"]) for row in stage["orders"]))

    def test_reattribution_leaves_group_totals_unchanged_but_shifts_target_decision(self):
        original, corrected, _ = self.payload["snapshots"]
        group_expected = (6285000, 4394000, 1891000, 30000, 10)
        self.assertEqual(group_expected, metrics(month_at(original, "2026-05")))
        self.assertEqual(group_expected, metrics(month_at(corrected, "2026-05")))
        self.assertEqual((1100000, 770000, 330000, 0, 2), metrics(month_at(original, "2026-05", "HBR")))
        self.assertEqual((480000, 360000, 120000, 0, 1), metrics(month_at(corrected, "2026-05", "HBR")))
        self.assertEqual((1240000, 950000, 290000, 0, 2), metrics(month_at(original, "2026-05", "RDG")))
        self.assertEqual((1860000, 1360000, 500000, 0, 3), metrics(month_at(corrected, "2026-05", "RDG")))
        self.assertEqual("HBR", order_at(original, "FL-2002")["branch_id"])
        self.assertEqual("RDG", order_at(corrected, "FL-2002")["branch_id"])
        self.assertEqual(self.payload["changes"][0]["moves"], [{
            "order_id": "FL-2002", "period": "2026-05", "from_branch": "HBR", "to_branch": "RDG",
            "net_sales_cents": 620000, "gross_profit_cents": 210000,
        }])
        cutoff = 2700
        self.assertEqual(cutoff, self.payload["target_margin_basis_points"])
        prior_harbor = month_at(original, "2026-05", "HBR")
        now_harbor = month_at(corrected, "2026-05", "HBR")
        self.assertGreaterEqual(prior_harbor["gross_profit_cents"] * 10000, prior_harbor["net_sales_cents"] * cutoff)
        self.assertLess(now_harbor["gross_profit_cents"] * 10000, now_harbor["net_sales_cents"] * cutoff)

    def test_two_returns_and_late_credit_at_line_grain_do_not_multiply_sales(self):
        _, corrected, final = self.payload["snapshots"]
        pre = order_at(corrected, "FL-2005")
        post = order_at(final, "FL-2005")
        self.assertEqual((820000, 512000, 308000, 2, 2),
                         tuple(pre[key] for key in (*KEYS[:3], "line_count", "adjustment_count")))
        self.assertEqual((745000, 512000, 233000, 2, 3),
                         tuple(post[key] for key in (*KEYS[:3], "line_count", "adjustment_count")))
        self.assertEqual(["RT-0503", "RT-0504", "CR-0601"], [e["event_id"] for e in post["adjustments"]])
        first, second = post["lines"]
        self.assertEqual(("01", 500000, 305000, 105000, 18000, 395000, 287000), tuple(first[key] for key in
                         ("line_id", "sales_cents", "cost_cents", "sales_reversed_cents", "cost_reversed_cents",
                          "net_sales_cents", "net_cost_cents")))
        self.assertEqual(("02", 350000, 225000, 0), tuple(second[key] for key in
                         ("line_id", "net_sales_cents", "net_cost_cents", "adjustment_count")))
        change = self.payload["changes"][1]
        self.assertEqual([], change["moves"])
        late, = change["late_events"]
        self.assertEqual(("CR-0601", "FL-2005", "2026-06-03", "2026-05", "MKT", -75000), tuple(late[key] for key in
                         ("event_id", "order_id", "posted_on", "period", "branch_id", "gross_profit_change_cents")))
        self.assertEqual(["2026-04", "2026-05"], [row["period"] for row in final["company_months"]])

    def test_publish_replays_checkpoints_and_unchanged_refresh_writes_nothing(self):
        output = self.temp() / "snapshot.js"
        for stage in ("original", "attributed", "current"):
            result, payload = publish(SAMPLE, stage, output)
            self.assertEqual(("published", stage), (result, payload["current_id"]))
        first = output.read_bytes()
        revision = output.stat().st_mtime_ns
        status, payload = publish(SAMPLE, "current", output)
        self.assertEqual("unchanged", status)
        self.assertEqual(first, output.read_bytes())
        self.assertEqual(revision, output.stat().st_mtime_ns)
        self.assertEqual(payload, json.loads(first.removeprefix(b"window.BRANCH_MARGIN_DATA = ").removesuffix(b";\n")))
        expected_revision = hashlib.sha256(json.dumps(
            {key: value for key, value in payload.items() if key != "revision"},
            sort_keys=True, ensure_ascii=True, separators=(",", ":"),
        ).encode("ascii")).hexdigest()
        self.assertEqual(expected_revision, payload["revision"])

    def test_damaged_input_rejected_through_normal_cli_keeps_previous_snapshot(self):
        root, sample = self.copy_sources()
        output = root / "snapshot.js"
        publish(sample, "current", output)
        last = output.read_bytes()
        with (sample / "current/adjustments.csv").open("a", encoding="utf-8") as source:
            source.write("CR-0602,FL-2005,99,2026-06-04,credit,2500,0\n")
        result = subprocess.run([
            sys.executable, "-B", str(ROOT / "refresh.py"), "--sample", str(sample), "--output", str(output),
        ], capture_output=True, text=True)
        self.assertEqual(1, result.returncode)
        self.assertIn("current: adjustments.csv:6: FOREIGN KEY constraint failed", result.stderr)
        self.assertEqual(last, output.read_bytes())
        self.assertEqual([output], list(root.glob("*.js")))

    def test_duplicate_credit_date_and_excess_reversal_fail_closed(self):
        corruptions = (
            ("CR-0601,FL-2005,01,2026-06-04,credit,300,0", "UNIQUE constraint failed"),
            ("CR-0602,FL-2005,01,06/04/26,credit,300,0", "Invalid isoformat string"),
            ("CR-0602,FL-2005,01,2026-06-05,credit,300,0", "on or before 2026-06-04"),
            ("CR-0602,FL-2005,01,2026-04-05,credit,300,0", "predates its order"),
            ("CR-0602,FL-2005,01,2026-06-04,credit,400000,0", "reversals exceed source"),
        )
        for row, cause in corruptions:
            with self.subTest(cause=cause):
                root, sample = self.copy_sources()
                output = root / "snapshot.js"
                with (sample / "current/adjustments.csv").open("a", encoding="utf-8") as source:
                    source.write(row + "\n")
                with self.assertRaisesRegex(ValueError, cause):
                    publish(sample, "current", output)
                self.assertFalse(output.exists())

    def test_rejected_atomic_replace_keeps_prior_bytes_and_cleans_staging(self):
        output = self.temp() / "snapshot.js"
        publish(SAMPLE, "original", output)
        last = output.read_bytes()
        with patch("refresh.os.replace", side_effect=OSError("simulated replacement failure")):
            with self.assertRaisesRegex(OSError, "simulated replacement failure"):
                publish(SAMPLE, "current", output)
        self.assertEqual(last, output.read_bytes())
        self.assertEqual([output], list(output.parent.iterdir()))


if __name__ == "__main__":
    unittest.main()
