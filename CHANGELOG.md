# Changelog

All notable changes to tokenpenny. Versions follow [semver](https://semver.org/);
0.x minor bumps may change default behaviour.

## 0.10.0

### Added
- **Budgets**: `"budget": { "daily", "weekly", "monthly" }` in `.tokenpenny.json`.
  `report` / `watch` print a Budget section, the status line flags ⚠ at 80% and 🚨 over
  the limit; `report --json` includes `budgets`.
- **CSV export**: `report --csv` and `blocks --csv` (raw numbers, RFC 4180, formula-injection safe).
- **Status line session cost**: reads the session JSON Claude Code pipes on stdin and
  shows the cost of the current session.
- CI runs on Linux, macOS and Windows (Node 22 and 24) and smoke-tests the built CLI.

### Fixed / more accurate
- **1-hour cache writes** (`usage.cache_creation.ephemeral_1h_input_tokens`) are billed at
  the 1h rate (2× input) instead of the 5-minute rate (1.25×).
- **Long-context tiers**: requests whose prompt exceeds 200k tokens use the model's
  `>200k` rates when it has them (e.g. Gemini 2.5 Pro).
- **5-hour blocks** are anchored to the top of the hour of their first event (matches
  Claude's session window and ccusage); JSON/CSV add `firstEventAt`.
- Pricing snapshot refreshed and now carries 1h-cache and >200k tier prices.
- Release workflow: npm Trusted Publishing (OIDC, no stored token) with npm ≥ 11.5.1,
  plus a tag ↔ `package.json` version check.

## 0.9.1

### Fixed
- Codex: history replayed into a resumed / forked rollout is no longer double-counted
  (timestamp-independent fingerprint of cumulative + per-turn usage).
- Project grouping and `-p` handle Windows paths (backslashes, UNC, drive-letter case).
- The `node:sqlite` ExperimentalWarning is no longer printed when reading OpenCode data.
- Parsed session files are cached by mtime + size, so `watch` refreshes only re-read
  changed logs.

## 0.9.0

### Changed
- Days, weeks, months, "today" and `--since YYYY-MM-DD` use the system time zone
  (previously UTC). `--tz <IANA zone>` / `TOKENPENNY_TZ` override; `--tz UTC` restores
  the old behaviour. `blocks` / `watch` show wall-clock times in that zone.

### Fixed
- JSONL session logs are streamed line by line instead of read into memory whole.
- DSH: only `<DSH_HOME>/sessions` is scanned, so backup and cache copies are not
  counted twice.

## 0.8.1

### Fixed
- One unreadable source no longer hides every other source: reports show partial data
  with a warning (`complete` / `failures` in `--json`); `--strict` restores exit code 2.
- `statusline` and `watch` no longer crash on unreadable sources; `watch` skips
  overlapping refreshes.
- DSH `.zst` sessions are decompressed with Node's built-in zstd (Node ≥ 22.15), falling
  back to the `zstd` CLI.

## 0.8.0 and earlier

See the [GitHub releases](https://github.com/0718lol/tokenpenny/releases).
