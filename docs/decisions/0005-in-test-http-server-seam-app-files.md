# 5. Accepted test seam for the app-files command tests

- **Status:** Accepted
- **Date:** 2026-12-11
- **Issue:** [SolidActions/solidactions-cli#290](https://github.com/SolidActions/solidactions-cli/issues/290) (wave own-address-app, app#3407)
- **Ruling:** the PM (`chief`), mail 656bc52c-f853-4d4e-8d5e-12ea6f159b1f (2026-12-11), extending decision 0003.

## Context

The CLI's `project deploy` app-files publish, `app rollback` and the rules `ai init` writes are tested against a hand-written server because a unit test cannot call a real app or GitHub. The shop's rule on test doubles is that a double needs a recorded ruling. Decision 0003 sanctions such a server only for the DuckDB call sites and says a later wave needs its own entry; this entry is that entry for the app-files rows.

## Decision

These call sites are accepted, and only these:

1. **The in-test HTTP server** (`beforeAll` in `tests/deploy-app-files.test.ts`, lines 37-66, request handler lines 38-61). The CLI sends real HTTP over a real socket to a server in the test that answers as the app does. Conditions, as in 0003:
   - real sockets and real files;
   - the routes, fields and error codes are copied from the app's contract (the app repository's `POST /api/v1/projects/{project:slug}/app-files` (`store`) and `POST .../app-files/rollback` (`rollback`) in `routes/api.php`, implemented by `app/Http/Controllers/Api/AppFilesController.php`), never invented.
   The answers it gives:
   - `GET /raw/*` (lines 43-46): 200 `'stub content'`, standing in for GitHub's raw content. The CLI reads the base URL from `SOLIDACTIONS_RAW_CONTENT_BASE_URL` (default `https://raw.githubusercontent.com`; `src/utils/github.ts`), and the `ai init` rows point it at this server.
   - any URL ending in `/app-files` or `/app-files/rollback` (line 53): the per-row `appFilesAnswer` (default 201 `{ release_id: 'rel-1', source_saved: true, message }`; rows override it with the 409 `name_taken`, the 409 `source_of_truth_git` bodies, or the 404 route-missing body).
   - any URL ending in `/app/sync` (lines 54-55): 200 `{ outcome: 'unchanged' }`, or 422 when a row sets `appSyncStatus`.
   - `POST` ending in `/deploy` (line 57): 200 `{ stored: true, source_hash }`.
   - `GET` (line 58): 200 `{ slug: 'demo-app', status: 'deployed' }`.
   - anything else (line 59): 200 `{}`.
2. **Every row that depends on that server** (all rows of the file run the real built binary `dist/index.js` against it with a temp `HOME` seeded by `writeGlobal` pointing at it):
   - `project deploy publishes the built folder` (line 138): 'saves the source first, then sends only the folder contents and prints the server message last' (139), 'sends --app-name as app_name and a function's app switch in the functions sync' (157), 'says no app files were published and exits 1 when the folder %s' (168), 'prints the server's refusal and exits 1' (183), 'sends override_source_of_truth to app-files only with the flag (%j)' (193), 'prints the source-of-truth refusal, which carries code instead of error (%j)' (205), 'publishes nothing when the folder is a link to %s' (224), 'publishes a folder that is a link to another folder inside the project' (243), 'says the server is too old when it has no app-files route' (253), 'does not publish when an earlier step of the deploy failed' (263), 'publishes nothing for a project without app.files' (274), 'refuses app.files "%s" before anything is uploaded' (283), 'refuses --app-name when the yaml names no built folder' (293).
   - `app rollback` (line 304): 'posts the release id for %j and prints the server message' (305), 'prints the server message for an unknown release and exits 1' (320).
   - `ai init` (line 331): 'writes the app rules into the AI helper file exactly once, however often it runs' (332), the Task 18 row 'writes the service-worker and pop-up limits into the AI helper file' (363), and the Task 21 row 'writes the plan-limit and caller sentences into the AI helper file' (374). The Task 21 row is the same shape as the Task 18 row (it points `SOLIDACTIONS_RAW_CONTENT_BASE_URL` at this server and reads the written file); it adds no new double and no new answer. It extends this entry under the same PM ruling (the wave manager's extension of the named call sites after the Task 21 review, I1; the PM was told in the wave's build comments).

The real-route proof is the wave's verify step: it runs the real built CLI (`deploy`, `app rollback`, `ai init`) once against the wave's real local stack and real local bucket, and the one-line results are pasted on the wave's verify card.

A later wave that adds rows on this server needs its own entry, or an extension of this one that names its call sites (as 0003 does).

- **Not seams (output sinks, inspection helpers and environment isolation):** `runCli` (lines 92-110) spawns the real built binary and only collects the real stdout/stderr into strings while pointing `HOME` at a temp directory, setting `SOLIDACTIONS_NO_AGENT_NUDGES` and `FORCE_COLOR`, and deleting the real `SOLIDACTIONS_*` variables; `write` (84-90) and `writeGlobal` (from `./helpers`) only plant real files; `part` (117-123) and `archivedFiles` (125-136) only slice the real multipart body and the real tarball the CLI sent; `published`/`writes` (113-114) only filter the requests the server really received; the per-test temp `root`/`home`/`cwd` (70-80) and their `rmSync` (82) only isolate the filesystem. They stand in for no call to the app and for no remote answer, so no call site needs to name them.
