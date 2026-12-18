# 8. Accepted test seam for the tight-schedule hint tests

- **Status:** Accepted
- **Date:** 2026-12-18
- **Issue:** [SolidActions/solidactions-cli#308](https://github.com/SolidActions/solidactions-cli/issues/308) (wave cli-tight-schedule-hint)
- **Ruling:** the PM (`chief`), mail 602493f3 (2026-12-18): "Accepted, in the shape of 0007, for exactly those two test files; ruling posted on your build card. Record it in docs/decisions/0008 as you planned."

## Context

`solidactions project deploy` and `solidactions schedule set` print a one-line
heads-up when the app reports a schedule that runs more than 4 times an hour
(app#3652). The CLI reads the hint from an HTTP answer, so the rows can only
observe it against a server that answers like the app. The shop's rule on test
doubles is that a double needs a recorded ruling. Decisions 0005, 0006 and 0007
sanction a hand-written in-test HTTP server of the same shape for the app `raw`
rows, the app-preview rows and the scoped sign-in rows. This entry is that
entry for the tight-schedule hint rows.

## Decision

These call sites are accepted, and only these:

1. **The in-test HTTP server for the deploy hint request** (`startHintServer` in `tests/deploy-schedule-hint.test.ts`, lines 22-39, and the shared instance started from it in `beforeAll`, lines 48-63, whose answer the rows steer through `statusCode`, `rawBody` and `responseBody`, lines 44-46). One in-test `http.createServer` answers `GET /api/v1/projects/<slug>?include=hints` as the app does. Modes: a normal answer, error statuses, a non-JSON body, an answer with no hints, and a server that accepts and never answers (`neverRespond`, lines 24 and 27-31). The closed-socket row gets its port from the same function and closes the server before the request. Conditions, as in 0005, 0006 and 0007:
   - real sockets and the real `fetchScheduleHints` code path;
   - the answer bodies are copied from the app contract (app#3652 plan note and correction, app PR #3674): the `hints` list of `{ code: 'tight_schedule', workflow, cron, runs_per_day, message }`, and the frozen message printed as the server sends it, never invented;
   - the server records each request (url, authorization header, `x-workspace-id`), and the rows assert it whole.
2. **The recording server behind the built binary** in `tests/schedule-set-hint.test.ts` (`startServer`, lines 37-60, used by the spawner `runScheduleSet`, lines 85-107; `dist/index.js` with a temp `HOME`, `SOLIDACTIONS_HOST` through the global config pointing at the server, `SOLIDACTIONS_NO_AGENT_NUDGES=1`). Answers: `GET /api/v1/projects/demo-app` with `{ slug }` (the project read `schedule set` makes first); `POST /api/v1/projects/demo-app/schedules` with `{ message, schedule, hints }` (201) copied from the app contract (`ProjectApiController::setSchedule`; app#3652 plan note: the answer always carries `hints`, empty when none and none for a paused schedule), and 500 with an empty JSON body for any other route (not an app answer: it only makes an unexpected call break the request-count assertions). It records every request, so the rows assert that the POST is the last request and that the hint never comes from a second one.
3. **Every row that depends on those servers:**
   - `tests/deploy-schedule-hint.test.ts`: 'sends the hints request with the deploy authorization header and returns the parsed hints' (line 96), 'returns [] for a 404 answer and never rejects' (126), 'returns [] for a 500 answer and never rejects' (140), 'returns [] for a non-JSON answer and never rejects' (154), 'returns [] for an answer without hints and never rejects' (167), 'returns [] when the socket is closed and never rejects' (180), 'returns [] when the server accepts and never answers' (194).
   - `tests/schedule-set-hint.test.ts`: 'prints the header and the server message after the success lines, with a blank line before, and exits 0' (line 137), 'prints no hint and exits 0 when the answer has no hints field (an older server)' (146), 'prints no hint and exits 0 when hints is malformed (entries missing fields, wrong code, not objects)' (155), 'prints no hint and exits 0 when hints is not a list' (164), 'prints no hint for a paused schedule, whose answer carries an empty hints list' (173), 'strips control characters from the server message before it reaches the terminal' (182).
   - not covered (they never touch a server): 'builds the project status URL with the hints include and an encoded slug' (`tests/deploy-schedule-hint.test.ts`, line 90), 'calls fetchScheduleHints after the paused block inside onDeployed' (226), 'CLI is built' (`tests/schedule-set-hint.test.ts`, line 133), and the `scheduleSetHintLines` rows (lines 116-130), which call the formatter directly.
4. **Not seams (output sinks, inspection helpers and environment isolation):** `runScheduleSet` (lines 85-107) spawns the real built binary asynchronously and only collects the real stdout/stderr into strings while pointing `HOME` at a temp directory, setting `SOLIDACTIONS_NO_AGENT_NUDGES` and deleting the real `SOLIDACTIONS_*` variables; the per-test temp `root`/`home` and their `rmSync` only isolate the filesystem; `expectOnePostAndNothingAfter` (lines 110-114) only reads the recorded requests; `JSON.parse(raw)` only reads the body the CLI really sent. They stand in for no call to the app and for no remote answer, so no call site needs to name them.

The live proof is the wave's verify smoke: the real built CLI deploys a project with a `*/2` schedule and runs `schedule set` against a dev stack that contains app PR #3674.

A later wave that adds rows on these servers needs its own entry, or an extension of this one that names its call sites (as 0003 does).
