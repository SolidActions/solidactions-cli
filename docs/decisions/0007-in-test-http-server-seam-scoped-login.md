# 7. Accepted test seam for the scoped sign-in tests

- **Status:** Accepted
- **Date:** 2026-12-17
- **Issue:** [SolidActions/solidactions-cli#299](https://github.com/SolidActions/solidactions-cli/issues/299) (wave scoped-cli-login)
- **Ruling:** the PM (`chief`), mail 472e5a32-1b60-4598-95a7-5bd339bc6e61 (2026-12-17): "decision 0007 accepted in the shape of 0006, for exactly the servers named in the plan's Test doubles section (…); answers copied from the app contract (app#3602, v0.379.0); each records the request body and asserts it whole. 0005 extended by the one ai init row. Real-route proof stays in verify's live smoke (scoped login against the dev stack, consent screen recorded)."

## Context

`solidactions login --areas/--allow-workspaces/--expires` narrows the
device-code request the CLI sends, and the narrowed request can only be
observed against a server that answers the device flow. The shop's rule on
test doubles is that a double needs a recorded ruling. Decision 0005
sanctions a hand-written in-test HTTP server of the same shape for the app
`raw` rows; decision 0006 does the same for the app-preview rows. This
entry is that entry for the scoped sign-in rows, and it also names the
pre-existing `tests/device-login-scope-fallback.test.ts` server
retroactively as a pre-existing call site.

## Decision

These call sites are accepted, and only these:

1. **The in-test HTTP server** (`startServer` in `tests/device-login-scoped-request.test.ts`, lines 19-40; same shape as `tests/device-login-scope-fallback.test.ts`, whose own `startServer` is named here as a pre-existing call site). The CLI sends real HTTP over a real socket to a server in the test that answers `POST /oauth/device/code` only. Conditions, as in 0005 and 0006:
   - real sockets and the real `requestDeviceCode` code path;
   - the answer bodies are copied from the app contract (`app/Http/Controllers/Cli/OAuth/DeviceAuthorizationController.php` and Passport's device-code response; RFC 8628 §3.2), never invented: 200 `{ device_code, user_code, verification_uri, expires_in, interval }`; 400 `{ error: 'invalid_scope', error_description }`; 400 `{ error: 'invalid_client' }`.
   The server records each JSON body; the rows assert it whole.
2. **The recording server behind the built binary** in `tests/login-scoped-flags.test.ts` (`acceptedCodeBody`, lines 35-46, `startServer`, lines 48-79, plus the `runCli`-shaped async `runLogin` spawner, lines 102-161, and `withServer`, lines 163-167; `dist/index.js` with a temp `HOME`, `SOLIDACTIONS_HOST` pointing at the server, `SOLIDACTIONS_NO_AGENT_NUDGES=1`). Answers: the same device-code bodies as above (`interval: 0.001`, as the sibling device-flow tests use, so the poll's one sleep is ~1ms), `POST /oauth/token` 400 `{ error: 'expired_token' }` (RFC 8628 §3.5, ends the poll), and 500 with an empty JSON body for any other route (not an app answer: it only makes an unexpected call break the request-count assertions). It also counts requests, so the refusal rows can assert zero.
3. **Every row that depends on those servers:**
   - `tests/device-login-scoped-request.test.ts`: 'sends the fine list with no hints when no request was given (plain login is unchanged)' (line 86), 'sends exactly client_id, scope, settings and session_seconds for areas, workspaces and expiry' (100), 'keeps the fine scope and sends only the workspace hint for a workspace-only request' (117), 'sends the workspace hint with every list tried when the first two are refused' (133), 'refuses with the cannot-narrow line after exactly one request when areas were asked and the server cannot narrow' (161), 'rethrows the original error when the server refuses for another reason, after sending the narrowed request' (173).
   - `tests/login-scoped-flags.test.ts`: '(a) refuses an unknown area on stderr with exit 1, empty stdout and zero requests' (177), '(b) refuses a workspace name on stderr with exit 1 and zero requests' (190), '(c) refuses scoped flags next to a key with the belong-to-the-browser line, zero requests, never printing the key' (201), '(d) signs in scoped: the device-code request carries the narrowed body, stdout shows the ask and the address, the fake code is never printed' (219), '(e) stops after one request when the server cannot narrow the areas' (245).
   - not covered (they never touch the server): 'CLI is built' (170).
4. The `ai init` row in `tests/deploy-app-files.test.ts` (Task 4): it uses the server already ruled by decision 0005 (`GET /raw/*` answering `'stub content'` for GitHub's raw content, through `SOLIDACTIONS_RAW_CONTENT_BASE_URL`). Entry 0007 extends 0005 by naming that one new row; the double is not new. The row: 'writes the SolidActions sign-in guide into the AI helper file exactly once' (line 387) — it runs `ai init --claude` twice through the built binary against that server and asserts the `SolidActions Sign-in` marker block appears exactly once with `solidactions login --areas` and `solidactions key link`.

The live proof is the wave's verify smoke: the real built CLI signs in scoped against the dev stack and the consent screen is recorded.

A later wave that adds rows on these servers needs its own entry, or an extension of this one that names its call sites (as 0003 does).

- **Not seams (output sinks, inspection helpers and environment isolation):** `runLogin` (lines 102-161) spawns the real built binary asynchronously (`childProcess.spawn`, awaited, stdin closed at once as `input: ''` was) and only collects the real stdout/stderr into strings while pointing `HOME` at a temp directory, setting `SOLIDACTIONS_NO_AGENT_NUDGES` and deleting the real `SOLIDACTIONS_*` variables; the per-test temp `root`/`home`/`cwd` and their `rmSync` only isolate the filesystem; `JSON.parse(raw || '{}')` only reads the body the CLI really sent. They stand in for no call to the app and for no remote answer, so no call site needs to name them.
