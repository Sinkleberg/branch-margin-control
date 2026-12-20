# Branch margin control

![A branch margin chart shows Harbor dropping from 30 to 25 percent after an attribution correction, below its 27 percent target.](evidence/cover.png)

[Open the offline dashboard](index.html) or inspect the [desktop preview](evidence/dashboard.png) and [mobile preview](evidence/dashboard-mobile.png). Keep the files in their original relative folders. The dashboard runs from `file://`. Fieldline Supply and its data are fictional.

## Results

| Snapshot and period | Group sales | Group gross profit | What changed |
| --- | ---: | ---: | --- |
| April 2026 | $59,180.00 | $17,710.00 | Five-branch comparison period |
| May 2026, original | $62,850.00 | $18,910.00 | Harbor margin appears to clear the 27.0% target at 30.0%. |
| May 2026, attribution corrected | $62,850.00 | $18,910.00 | Restoring order FL-2002 to Ridge moves $2,100.00 of gross profit. Harbor falls to 25.0% and misses the target. |
| May 2026, latest validated | $62,100.00 | $18,160.00 | Credit CR-0601 posted Jun 3 and reduces May sales and gross profit by $750.00. |

## Five-minute walkthrough

1. Open the dashboard. Leave May and all branches selected. Switch from **Original extract** to **Attribution corrected**. Verify that both group dollar KPIs stay fixed.
2. Filter to **Harbor** and switch those two snapshots again. The target is 27.0%. Harbor moves from 30.0% to 25.0%. Open order **FL-2002** from **What changed** to see Ridge and the two sales lines in the corrected snapshot.
3. Go back to **All branches** and choose **Latest validated**. Open **FL-2005** to find two May returns and the Jun 3 credit on line 01. May gross profit is $18,160.00. Switching to April gives $17,710.00 and clears the May-specific change cards.

## Reproduce

Requires Python with SQLite 3.37 or newer for the reporting pipeline. It uses the standard library. From this folder:

```text
python -B refresh.py
python -B refresh.py
python -B -m unittest -v
node browser-smoke.cjs
```

The first command typically prints `unchanged` because the package includes its latest snapshot. To reproduce the sequence in a scratch location, pass `--output` with a scratch file outside the source tree and run `--through original`, `--through attributed`, then `--through current`. Repeating the current refresh keeps the revision and published bytes unchanged. The test suite copies the sources, appends a credit referencing a missing order line, runs the normal CLI, and verifies that the published snapshot survives byte for byte.

The browser smoke uses the preinstalled Windows Codex Node Playwright modules and Chromium headless shell 1259 by default. Set `BRANCH_MARGIN_NODE_MODULES` and `BRANCH_MARGIN_CHROMIUM` to the corresponding local paths when those tools live elsewhere. Images and a [browser receipt](evidence/browser-smoke.json) are regenerated under `evidence` by default. To write them to a scratch directory instead, pass the directory as the first argument to the script. The dashboard itself needs neither Python nor Playwright once the snapshot exists.

## Model and scope

- Shared [branch](sample/branches.csv) and [line](sample/lines.csv) exports plus [original](sample/original), [corrected](sample/attributed) and [latest](sample/current) order and adjustment snapshots exercise 20 orders, 40 lines and four adjustment rows in the final cut. Source dates use ISO format. Money stays in integer USD cents through the SQL pipeline.
- [Schema](sql/schema.sql) enforces source keys. The [SQL report](sql/report.sql) aggregates returns and credits to order-line grain before joining to sales and costs. The reporting month follows the original order. The posting date remains visible and must be on or before the snapshot cutoff.
- The script validates the full data before atomically replacing one offline snapshot file. The simulated cutoffs come from the three known source checkpoints and are separate from the report period. A repeat of the same inputs gives the same revision.
- This local example validates a known CSV schema and known branch/reporting rules. It does not provide a multi-writer refresh service, general ledger accounting, FX or tax handling, scheduled ingestion, actual branch results, or a Power BI deployment. Snapshot replacement assumes a single local writer on one filesystem.

## Buyer-ready wording

- I can build a repeatable branch-margin report from CSV exports and trace every adjustment back to the order line.
- In my fictional sample, a wrong-branch order kept group totals unchanged but moved one location below its margin target.
- For a monthly pilot, I can reconcile two closed periods, show late credits by original order, and prove that a damaged refresh preserves the previous report.
