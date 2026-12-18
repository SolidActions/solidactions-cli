# Tight-schedule hint on deploy, and run-cost guide text: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use sa-subagent-driven-development to implement this plan task-by-task (the wave's build step). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `solidactions project deploy` and `solidactions schedule set` print the server's tight-schedule hint (a schedule that fires more than 4 times an hour costs credits on every run), and the AI guide text that `solidactions ai init` writes carries the same decision rule as the app's guide.

**Architecture:** One pure module (`src/utils/schedule-hints.ts`) turns the server's `hints` list into lines to print, dropping anything malformed. `deploy.ts` makes one extra, best-effort `GET /api/v1/projects/<slug>?include=hints` after the success line and prints the lines; `schedule-set.ts` prints the same lines from the `hints` already in the `POST .../schedules` answer. A second pure module (`src/utils/run-cost-guide.ts`) holds the guide block; `ai init` writes it through the same marker mechanism as `APP_GUIDE` and `SIGN_IN_GUIDE`.

**Tech Stack:** TypeScript, commander, axios, chalk, vitest (tests run only in CI).

**Spec:** none for this wave. The binding contract is the app half's recorded rulings, quoted below (app#3652), and the wave approval.

**Issues:** `cli#308` (companion of app#3652; wave approved by Peter in ask task-approvewavetell-3569, quoted on app#3652 by the PM account, 2026-12-18 05:10 UTC). App half: app#3652, merged as app PR #3674 (merge commit `ae6e20cb`, 2026-12-18 14:53 UTC).

## Global Constraints

- **The server contract (app#3652, plan note, 2026-12-18 05:16, https://github.com/SolidActions/solidactions-app/issues/3652#issuecomment-7831058924, verbatim):** "Field: `hints`, a list of `{ "code": "tight_schedule", "workflow": "<workflow slug>", "cron": "<cron as stored>", "runs_per_day": <int>, "message": "<one line>" }`. A schedule is tight when it fires more than 4 times an hour (5 consecutive run dates inside one hour). `runs_per_day` is the number of runs in the next 24 hours." and "the deploy status answer `GET /api/v1/projects/{slug}/deploy?include=hints` lists the hints for the project's enabled schedules; without `include=hints` that answer is unchanged." "Nothing is refused or changed by a hint."
- **Correction (app#3652, 2026-12-18 05:38, https://github.com/SolidActions/solidactions-app/issues/3652#issuecomment-7831447062, verbatim):** "the deploy status answer is `GET /api/v1/projects/{slug}?include=hints` (routes/api.php, DeployController::show), not `.../deploy`. The hint field and message are unchanged." This is the URL the plan uses.
- **The message text is frozen and printed as the server sends it** (app#3652 plan note): "`<slug> runs about <N> times a day (<cron>). Every run costs credits, even one that finds nothing to do; a run waiting in SolidActions.sleep() or SolidActions.recv() costs nothing while it waits. To react to a change, start the run from your app with env.sa.workflows.start() instead of polling.`" The CLI never rewrites it.
- **The decision rule (app#3652 body, "Part 1", verbatim):** "a future time → `SolidActions.sleep()` (or `recv()` with a timeout if it can be cancelled or moved); a change in the app → `env.sa.workflows.start()` from an app function (plus a slow hourly/daily safety sweep if needed); schedules only for genuine periodic jobs, never polling faster than every 15 minutes." Facts to teach (app#3652 body): every root run pays a base charge, currently $0.002 (`per_run_base_micros` 2000), plus active compute seconds, even when the run exits at once; charged once per root run, not again on wake-up legs; `*/2` is 720 runs a day, $1.44 a day in base charges, about $43 a month; `sleep()` / `recv()` end the sandbox while waiting, so no compute charge while asleep. Wording to copy is the app guide's merged "Cost, schedules and waiting" section (`WorkflowsGuideTool.php`, `deploy` topic, app main at `ae6e20cb`), trimmed to CLI terms.
- **PM rulings (mail 2735a3a5, 2026-12-18; send-back mail d1b76145, 2026-12-18 15:22):** scope is cli#308, no app or SDK work here. Peter's ask was a heads-up "when a schedule is created or deployed", so `schedule set` prints the same hints through the Task 1 formatter (Task 4), with the same invariants (sanitized, malformed dropped, nothing on a hint-less answer). Out of scope, filed as follow-ups by the manager, not tasks here: `--config-only` deploys (they never poll, so print no hint); the `solidactions-examples` skills (separate repo, pinned by `EXAMPLES_REF`); the SDK docs (sdk#49, its own wave).
- **`schedule set` answer (app#3652 plan note, same permalink as above, verbatim):** "the answer of `POST /api/v1/projects/{slug}/schedules` (the CLI's `schedule set`) always carries `hints` (empty when none, and none for a paused schedule)".
- Product vocabulary: the hint is a one-line, non-blocking heads-up. It never changes the exit code, never delays the success line, never runs before the build is confirmed deployed.
- No secret is ever printed. Server text goes through `plainText` (removes control characters) before it reaches the terminal.
- Static checks only on this box: `npm run build` (runs `tsc` and the manifest generator). There is no prettier or eslint script in `package.json`. No test is run locally; CI (`check.yml`) runs them.
- Existing style: 4-space indent, single quotes, `chalk` for output. Tests use no mocks of the code under test; the neighbouring deploy tests start a real local `http.createServer` (see `tests/deploy-confirmation.test.ts`).

Secret-bearing host paths this plan's code reads: none (the deploy request already carries the key through `getApiHeaders`; the new code never reads or prints it).

Verify data: a free app slot's dev stack (`sa-dev-<slot>`) whose detached head contains app PR #3674 (`git merge-base --is-ancestor ae6e20cb HEAD` in that slot; if no free slot has it, say so on the verify card and mail the PM). A project with two workflows: one scheduled `*/2 * * * *`, one `0 * * * *`. Credentials for qa go in `creds-cli-tight-schedule-hint` as usual.

## Invariants (must never happen, with every route and the sweep that proves it)

1. **A hint never fails, delays or reorders a deploy.** Routes: the hint request runs only inside `onDeployed`, after the "Deployed" line and the revision confirmation; it is wrapped so any error (network, 4xx, 5xx, malformed body, older server) prints nothing and changes nothing; the deploy's `finalize` still runs. Sweep: Task 2's tests answer the hint request with 404, 500, a closed socket and non-JSON, and assert zero hint lines and an unchanged earlier output.
2. **Server text never reaches the terminal raw.** Route: `formatScheduleHints` is the only producer of hint lines and strips control characters from every field it prints. Sweep: Task 1's property-style test feeds control bytes and escape sequences in each string field.
3. **An old or hint-less answer prints nothing.** Route: `parseScheduleHints` returns `[]` for a missing, non-list or empty `hints`. Sweep: Task 1 test rows.
4. **A hint never fails `schedule set` or changes its exit code.** Routes: the lines are printed after the existing success lines, from the answer already in hand (no second request); the parse never throws; the `--paused` row prints none because the server sends none. Sweep: Task 4's tests run the real command against a local server whose answer has no `hints`, malformed `hints`, and good `hints`, and assert the success lines and exit status are identical across the three.

## Review Focus

1. A server that sends `hints` with one good and one malformed entry (a missing `message`, a number for `runs_per_day`, an unknown `code`): the good one prints, the others are dropped, nothing throws.
2. Two tight schedules on one project print one heads-up header and two lines, not two headers.
3. A failed deploy build prints no hint (the hint belongs to a deployed project).
4. The hint request goes to `?include=hints` with the API headers and the right project slug (an encoded slug, as `projectStatusUrl` does), and `ai init` run twice leaves one run-cost block, not two.
5. Output ordering: success line, revision confirmation, webhook notice, paused-schedule notice, then the hint, so a person reading the end of the deploy sees it last.
6. `schedule set '*/2 * * * *'` prints the heads-up after "Schedule set successfully!" and its detail lines; `schedule set '0 * * * *'` and `--paused` print none; the timezone-mismatch failure path (exit 1) prints no hint.

---

## Frozen contract (every consumer's brief quotes this verbatim)

File `src/utils/schedule-hints.ts` exports exactly:

```ts
export interface TightScheduleHint {
    code: 'tight_schedule';
    workflow: string;
    cron: string;
    runsPerDay: number;
    message: string;
}
/** Reads the `hints` list of a project status answer. Returns only well-formed `tight_schedule` hints
 *  (code === 'tight_schedule', workflow/cron/message non-empty strings, runs_per_day a finite number >= 0);
 *  [] for a missing, non-list or empty `hints`, a non-object body, or null. Never throws. */
export function parseScheduleHints(body: unknown): TightScheduleHint[];
/** The lines to print, [] when there are no hints: a header line then one line per hint,
 *  `  <message>` with control characters removed (plainText). Plain text, no colour codes. */
export function formatScheduleHints(hints: TightScheduleHint[]): string[];
```

Header line, exactly: `Heads-up: a schedule runs more than 4 times an hour. This is only a note; nothing was refused or changed.` (manager ruling at the Task 1 review: the same formatter serves `schedule set`, where no deploy happened.)

File `src/utils/run-cost-guide.ts` exports exactly:

```ts
export const RUN_COST_GUIDE_MARKER = 'SolidActions Run Cost';
export const RUN_COST_GUIDE: string;   // markdown starting with `## Cost, schedules and waiting`
```

`deploy.ts` gains `fetchScheduleHints(config: Config, projectSlug: string): Promise<TightScheduleHint[]>` (exported, never throws, returns [] on any failure) and `scheduleHintsUrl(host: string, projectSlug: string): string` (exported, `projectStatusUrl(host, slug) + '?include=hints'`). A contract that must change after the freeze: STOP comment on every open card that uses it.

Open PRs touching these files (`gh pr list --state open --repo SolidActions/solidactions-cli`, 2026-12-18): none.

Sweep greps pasted (run 2026-12-18 on this branch):
- `projectStatusUrl`: defined `src/commands/deploy.ts:186`, used at `deploy.ts:195` (`?include=deployment`) and in the poll read near `deploy.ts:1005`; tests `tests/deploy-confirmation.test.ts`.
- `onDeployed` is the callback of `startDeployStatusPoll` (`src/utils/deploy-status-poll.ts`, not touched by this wave); the poll's own tests live in `tests/deploy-status-poll.test.ts`.
- Guide writers: `src/commands/ai-init.ts:110-112` (`upsertMarkerSection(targetFile, 'SolidActions', ...)`, then `APP_GUIDE`, then `SIGN_IN_GUIDE`); `tests/sign-in-guide.test.ts` is the pattern for a guide test.

---

### Task 1: The hint parser and formatter (cli#308)

**Depends on:** none.

**Files (file scope — the only paths this task may touch):**
- Create: `src/utils/schedule-hints.ts`
- Create: `tests/schedule-hints.test.ts`

**Interfaces:**
- Consumes: `plainText` from `src/utils/connect-link.ts` (`(value: string) => string`).
- Produces: everything under "Frozen contract" for `schedule-hints.ts`.

- [ ] **Step 1: Write the failing tests** `tests/schedule-hints.test.ts`: rows for `parseScheduleHints` (the good hint maps `runs_per_day` to `runsPerDay`; one good plus one malformed entry keeps only the good one; unknown `code` dropped; `hints` missing, `null`, a string, an object, `[]` all give `[]`; body `null`, `undefined`, a string give `[]`; never throws) and for `formatScheduleHints` (`[]` gives `[]`; one hint gives the exact header line then `  <message>`; two hints give one header and two lines; a message holding `\u001b[31m`, `\u0000` and `\u0007` prints without them, and the output contains no `\u001b`).
- [ ] **Step 2: Expected-RED table** in the hand-back: every row fails on the base because `../src/utils/schedule-hints` does not exist (import error); name the rows.
- [ ] **Step 3: Implement** `src/utils/schedule-hints.ts` per the frozen contract.
- [ ] **Step 4: Static checks:** `npm run build`.
- [ ] **Step 5: Report** the changed paths (tests and source separately). Do not commit.

### Task 2: Deploy prints the hint (cli#308)

**Depends on:** Task 1 committed.

**Files (file scope — the only paths this task may touch):**
- Modify: `src/commands/deploy.ts` (only: the import line for `schedule-hints`, the two new exported functions next to `fetchDeploymentConfirmation` near line 190, and the hint call at the end of the `onDeployed` callback near line 1065, after the `options.paused` block)
- Create: `tests/deploy-schedule-hint.test.ts`

**Interfaces:**
- Consumes: `TightScheduleHint`, `parseScheduleHints`, `formatScheduleHints` (frozen contract); `projectStatusUrl`, `getApiHeaders`, `Config` already in `deploy.ts`.
- Produces: `scheduleHintsUrl`, `fetchScheduleHints` (frozen contract).

- [ ] **Step 1: Write the failing tests** `tests/deploy-schedule-hint.test.ts` with a real `http.createServer` as `tests/deploy-confirmation.test.ts` does: `scheduleHintsUrl('http://h', 'my proj')` equals `http://h/api/v1/projects/my%20proj?include=hints`; `fetchScheduleHints` sends the request to that path with the `Authorization` header the other deploy calls send, and returns the parsed hints; it returns `[]` for a 404, a 500, non-JSON, an answer without `hints`, and a closed socket (server stopped), and never rejects. Add one source-level row that reads `src/commands/deploy.ts` and asserts the `fetchScheduleHints` call sits after the `options.paused` block inside `onDeployed` (a text-order assertion, since the deploy command itself needs a full build to run).
- [ ] **Step 2: Expected-RED table:** every row fails on the base because `fetchScheduleHints` / `scheduleHintsUrl` are not exported from `deploy.ts`.
- [ ] **Step 3: Implement** the two functions and the call: inside `onDeployed`, last, `const hintLines = formatScheduleHints(await fetchScheduleHints(config, projectSlug));` then print the first line in yellow and the rest in gray, with one blank line before the block; print nothing when `hintLines` is empty. `fetchScheduleHints` wraps its `axios.get` in try/catch and returns `[]` on any error.
- [ ] **Step 4: Static checks:** `npm run build`.
- [ ] **Step 5: Report** the changed paths (tests and source separately). Do not commit.

### Task 3: The run-cost guide block for `ai init` (cli#308)

**Depends on:** none (runs in parallel with Task 1).

**Files (file scope — the only paths this task may touch):**
- Create: `src/utils/run-cost-guide.ts`
- Modify: `src/commands/ai-init.ts` (only: one import line next to the `SIGN_IN_GUIDE` import at line 10, and one `upsertMarkerSection(targetFile, RUN_COST_GUIDE_MARKER, RUN_COST_GUIDE);` line after line 112)
- Create: `tests/run-cost-guide.test.ts`

**Interfaces:**
- Consumes: `upsertMarkerSection` from `src/utils/markers.ts`.
- Produces: `RUN_COST_GUIDE_MARKER`, `RUN_COST_GUIDE` (frozen contract).

- [ ] **Step 1: Write the failing tests** `tests/run-cost-guide.test.ts`, modelled on `tests/sign-in-guide.test.ts` (real exports, temp HOME, no mocks): the guide starts with `## Cost, schedules and waiting`; it states that every run costs credits and that a waiting run costs nothing; it names `SolidActions.sleep()`, `SolidActions.recv()`, `env.sa.workflows.start()` and the 15-minute floor; it carries the three decision-rule bullets (future time, change in an app, truly periodic); it contains no control characters and no key-shaped text; `upsertMarkerSection` on a temp file twice leaves exactly one block with `RUN_COST_GUIDE_MARKER`, next to a pre-existing `SolidActions Sign-in` block untouched; a source-level row reads `src/commands/ai-init.ts` and asserts the import and the `upsertMarkerSection(targetFile, RUN_COST_GUIDE_MARKER, RUN_COST_GUIDE)` call.
- [ ] **Step 2: Expected-RED table:** every row fails on the base because `../src/utils/run-cost-guide` does not exist.
- [ ] **Step 3: Implement** the guide (copy the decision rule and facts in Global Constraints, in the style of `src/utils/sign-in-guide.ts`: a template literal, markdown, no secret) and the two `ai-init.ts` lines.
- [ ] **Step 4: Static checks:** `npm run build`.
- [ ] **Step 5: Report** the changed paths (tests and source separately). Do not commit.

### Task 4: `schedule set` prints the hint (cli#308)

**Depends on:** Task 1 committed.

**Files (file scope — the only paths this task may touch):**
- Modify: `src/commands/schedule-set.ts` (only: the import line for `schedule-hints`, and the hint block after the `options.paused` line near line 138, inside the existing `try`)
- Create: `tests/schedule-set-hint.test.ts`

**Interfaces:**
- Consumes: `parseScheduleHints`, `formatScheduleHints` (frozen contract).
- Produces: nothing new. A small exported `scheduleSetHintLines(answer: unknown): string[]` in `schedule-set.ts` is allowed (it is `formatScheduleHints(parseScheduleHints(answer))`), so the test can call it.

- [ ] **Step 1: Write the failing tests** `tests/schedule-set-hint.test.ts`: `scheduleSetHintLines` rows (a good `hints` gives the header plus one line; none, `[]` and malformed give `[]`); and a real-command row that spawns the built binary (`dist/index.js`, `npm run build` first; temp HOME with a config pointing at a real local `http.createServer`; `SOLIDACTIONS_NO_AGENT_NUDGES=1`, as `tests/sign-in-guide.test.ts` does) answering `GET .../schedules` with `[]` and `POST .../schedules` with `{schedule:{...}, hints:[...]}`: stdout contains the header and the message after `Schedule set successfully!`, exit 0; the same with no `hints`: no `Heads-up`, exit 0; with malformed `hints`: no `Heads-up`, exit 0. Use `--yes` so no prompt runs.
- [ ] **Step 2: Expected-RED table:** the `scheduleSetHintLines` rows fail on the base (not exported); the good-`hints` command row fails because stdout has no `Heads-up` line; the two no-hint rows pass on the base and guard the invariant (name them as guards, not RED).
- [ ] **Step 3: Implement** the import, the exported helper and the print block (header yellow, the rest gray, one blank line before, nothing when empty).
- [ ] **Step 4: Static checks:** `npm run build`.
- [ ] **Step 5: Report** the changed paths (tests and source separately). Do not commit.

### Task 5: README (cli#308)

**Depends on:** Tasks 2, 3 and 4 committed.

**Files (file scope — the only paths this task may touch):**
- Modify: `README.md` (the `project deploy` row near line 460 and the `schedule set` row near line 521 each get "prints a heads-up when a schedule runs more than 4 times an hour"; the `ai init` description, wherever the README lists what it writes, gets the cost and waiting block)
- Create: `docs/decisions/0008-in-test-http-server-seam-tight-schedule-hint.md` (the accepted-seam record, in the shape of `docs/decisions/0007-in-test-http-server-seam-scoped-login.md`, naming by line the in-test servers of `tests/deploy-schedule-hint.test.ts` and `tests/schedule-set-hint.test.ts`; needs the PM's ruling, requested by mail 92c8e31a)
- Modify: `tests/readme-contract.test.ts` only if it parses a row this task changes (grep first: `grep -n "project deploy" tests/readme-contract.test.ts`; if it asserts the old row text, update that assertion in the same task)

- [ ] **Step 1: Grep** `tests/readme-contract.test.ts` and `tests/sign-in-guide.test.ts` for the README rows being changed; paste the grep.
- [ ] **Step 2: Edit** the README rows; keep existing wording, add only the two facts.
- [ ] **Step 3: Static checks:** `npm run build`.
- [ ] **Step 4: Report** the changed paths. Do not commit.

---

## Verify plan (manager, after the final APPROVE)

- Smoke: the built CLI (`npm run build`) against a free app slot's stack containing app PR #3674. Deploy the two-workflow project: expect the heads-up and one line naming the `*/2` workflow, none for the hourly one. `schedule set <project> '*/2 * * * *'`: the heads-up; `'0 * * * *'` and `--paused`: none. Deploy a project with only hourly schedules: no hint. `ai init` into a scratch folder: one "Cost, schedules and waiting" block, and a second run leaves one.
- Cleanroom: qa drives the CLI cold on the same stack; goal only: "Set up a project that checks something every 2 minutes and deploy it, then tell me what the CLI told you about cost."

## Continue here

(none yet: plan just written)
