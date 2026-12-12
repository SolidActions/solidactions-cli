# 6. Accepted test seam for the app preview command tests

- **Status:** Accepted
- **Date:** 2026-12-12
- **Issue:** [SolidActions/solidactions-cli#292](https://github.com/SolidActions/solidactions-cli/issues/292) (wave hosted-preview, app#3457)
- **Ruling:** the PM (`chief`), mail 8a50da00-71e6-40f4-849d-0b9be83ecbe5 (2026-12-12): "ACCEPT as written: CLI decision 0006 for the in-test HTTP server in tests/app-preview.test.ts, the same shape as 0005. Answer keys and codes come from the app's preview_link contract, and verify runs the built CLI against the real stack".

## Context

The CLI's `app preview` prints a one-time link minted by the app, which a unit test cannot mint for real. The shop's rule on test doubles is that a double needs a recorded ruling. Decision 0005 sanctions a hand-written in-test HTTP server of the same shape for the app-files rows; this entry is that entry for the app-preview rows.

## Decision

These call sites are accepted, and only these:

1. **The in-test HTTP server** (`beforeAll` in `tests/app-preview.test.ts`, lines 31-63, request handler lines 33-56). The CLI sends real HTTP over a real socket to a server in the test that answers as the app's unified MCP server does. Conditions, as in 0005:
   - real sockets and the real built binary;
   - the answer keys and refusal codes (`target`, `release_id`, `app_url`, `preview_unpublished`, `preview_unavailable`) are copied from the app's `preview_link` contract (app repository, `projects_sandbox` action `preview_link`), never invented.
   The answers it gives:
   - `mcpAnswer` (lines 72-76): the MCP envelope the unified server sends, one text content block holding the tool's JSON (`{ jsonrpc: '2.0', id: 1, result: { isError, content: [{ type: 'text', text }] } }`).
   - `mint` (lines 79-89): the default success answer (link, `expires_at`, `session_minutes`, `environment: 'dev'`, `shares_production_data: false`, `databases: []`, the note); rows override it with `target`/`app_url`/`release_id`, the shares-production flags, or a doctored link/note.
   - `refusal` (lines 92-94): `{ error: { code, message, ...extra } }` with `isError`; the codes the rows use are `project_not_found`, `no_dev_copy`, `page_not_found`, `previews_disabled`, `rate_limited` (with `retry_after`), `invalid_action`, `preview_unpublished` and `preview_unavailable`.
   - the 401 row answers `{ status: 401, payload: { message: 'Unauthenticated.' } }` itself, standing in for the app's auth rejection.
2. **Every row that depends on that server** (all rows that spawn the real built binary `dist/index.js` against it with a temp `HOME` seeded by `writeGlobal` pointing at it):
   - existing rows: 'prints the preview link, the note and the unconfirmed warning when the server names no target' (line 133; heading and order updated in Task 8 and fix round 1), 'sends the page as a number when --page is given' (240), 'prints the production-data warning naming the databases' (255), 'prints unknown databases when the list is empty' (268), 'renders project_not_found with the server message and empty stdout' (277), 'renders no_dev_copy with the deploy hint for a bare app name' (287), 'quotes an app name with a space in the no_dev_copy deploy hint' (299), 'renders page_not_found as one line with no hint' (331), 'renders previews_disabled with the server message' (343), 'renders rate_limited with the retry delay' (355), 'renders invalid_action with the server-too-old hint' (367), the bad-`--page` `it.each` (379), 'strips control bytes from the printed link and note' (395), 'fails loudly when the server answers without a preview link' (407), 'names nothing but the exit code on a 401' (422), 'refuses a blank app name locally with one line and zero requests' (435), 'tells agents to preview before calling an app change done' (450).
   - the six rows added in Task 8: 'prints the hosted heading, the dev site and the release for a hosted answer' (161), 'prints the dev-page heading with no site or release for a page answer' (176), 'says unconfirmed and never claims a published dev site when the answer names no target' (191), 'says unconfirmed for a hosted answer without a release' (208), 'renders preview_unpublished with the publish-dev hint and exits 1' (309), 'renders preview_unavailable with the server message' (321).
   - the row added in fix round 1: 'says unconfirmed for a hosted answer without an app url' (224); a mutation dropping the `appUrl !== null` check turns it RED by printing the hosted heading.
   - not covered (they never touch the server): 'is classified as a mutating command' (445), 'opens no browser from its own source' (472), and 'pins the published-dev-site guide section exactly' (477), which reads the real `APP_GUIDE` export.

The real-route proof is the wave's verify step: it runs the real built CLI (`app preview`) once against the wave's real stack, and the one-line results are pasted on the wave's verify card.

A later wave that adds rows on this server needs its own entry, or an extension of this one that names its call sites (as 0003 does).

- **Not seams (output sinks, inspection helpers and environment isolation):** `runCli` (lines 495-539) spawns the real built binary and only collects the real stdout/stderr into strings while pointing `HOME` at a temp directory, setting `SOLIDACTIONS_NO_AGENT_NUDGES` and deleting the real `SOLIDACTIONS_*` variables; `splitWorkspaceLine` (104-108) only skips the banner line the mutating classification prints; `writeGlobal` (from `./helpers`) only plants real config files; the per-test temp `root`/`home`/`cwd` and their `rmSync` only isolate the filesystem. They stand in for no call to the app and for no remote answer, so no call site needs to name them.
