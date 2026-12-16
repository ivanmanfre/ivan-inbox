# Intel benchmarks

The Benchmarks tab reads the operator-only `intel_benchmarks_v1` endpoint when opened.
Published tables remain available regardless of feed freshness or review state. The private
invitation and first DM summaries are calculated on each read. Neither the release file nor
the published-table CSV contains internal results.

## Updating published tables

Each release is a reviewed JSON array with a stable ID per table. Use a new ID for a new
cohort or edition. Keep the existing ID for corrections. The importer validates every row,
merges in one request and compares the returned data. Missing IDs stay in the archive.
Run validation with `python3 tools/benchmarks/import.py tools/benchmarks/2026-12-16.json`.
Supply the Ivan project SUPABASE_URL and SUPABASE_SERVICE_KEY in the operator shell and
append `--apply` to publish a reviewed release. Keep these credentials out of the web app.

Each row supplies a segment followed by measured values in heading order. Include period,
sample, evidence URL and an explicit limitation, including whether the rate uses invites,
accepted connections, conversations or booked meetings. Preserve distinct denominators.
Source counts are unique report URLs. Tables may use overlapping samples.

## December 2026 release

The release includes all 54 studies listed at https://www.reachium.io/research at collection,
including the 24 found in the existing archive. The breakdowns from
https://www.abstraktmg.com/sales-benchmarks.csv cover 15 services. The marketing and sales
reports linked in the remaining rows include tabular results and selected figures checked
against the original charts or text. The Belkins 2025 weekday labels conflict with its prose.
Use the chart labels with the displayed caveat. No claim of independent replication is implied.

## Internal counts

The database uses the existing outreach seat registry and limits results to Ivan, Anna and Leah.
Each prospect record counts once per cohort. A prospect can appear in both cohorts. The clock
starts at the invitation or the first outbound DM. An invite or DM must be at least 720 hours
old. The first non-reaction inbound in a cold conversation counts even if it follows a later
message. A call booking timestamp is a recorded outcome, without channel attribution.
Warsaw time determines the send month, weekday and hour. The newest month is partial.
