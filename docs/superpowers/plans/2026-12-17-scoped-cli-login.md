# Scoped CLI sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use sa-subagent-driven-development to implement this plan task-by-task (the wave's build step). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `solidactions login` can ask the server for a narrower, pre-filled sign-in (areas, workspaces, session length), and `solidactions key link` builds the matching pre-scoped API key link offline; the CLI's own hints and the AI guidance `ai init` installs lead with them.

**Architecture:** One pure module (`src/utils/scoped-login.ts`) parses and validates the flags and builds the three outputs the CLI needs: the `settings` text and `session_seconds` for `POST /oauth/device/code`, the narrowed OAuth `scope` list, and the `/settings/api-keys?new=<settings>` link. `device-login.ts` sends them; a new `key link` command prints the link; hint texts and an inline AI guide block point at both.

**Tech Stack:** TypeScript, commander, axios, vitest (tests run only in CI).

**Spec:** none for this wave. The binding contract is the app half's recorded rulings, quoted below (app#3598 comments, 2026-12-16 19:24 to 2026-12-17 00:44, by the PM account on the issue) and Peter's go on cli#299.

**Issues:** `cli#299` (Peter's go cede32a7 via sa-gemi, 2026-12-16; wave approved by Peter in ask task-approvewave-a835, 2026-12-17). App half: app#3598, shipped in app v0.379.0.

## Global Constraints

- **The server contract (app#3598, verbatim, final list of 2026-12-17 00:21):** two optional fields in the body of `POST /oauth/device/code`: `settings` ("1-512 characters of `A-Za-z0-9._~-`": pieces joined by `~`: `w-<id, slug or name_with_underscores>` repeatable, `w-all`, `<line>-r` or `<line>-e` for `deploy`, `runs`, `env`, `crews`, `docs`, `databases`) and `session_seconds` (`3600`, `86400`, `604800` or `2592000`). "Send only the documented pieces."
- **Closed screen rules (app#3598, 2026-12-17 00:21, the PM's rule "A request that asked for less must never open wider than it asked"):** the server opens the screen with every area Off when `settings` is outside the charset or length, has a piece with no `-` or with `-` first or last, names one area with two levels, mixes `w-all` with a named `w-…`, names an area the screen does not offer, carries any `only-` piece, names workspaces none of which match, or when `session_seconds` is not one of the four values. The CLI refuses every one of those cases it can see before sending. It cannot see "names workspaces none of which match" (which workspaces the person belongs to is unknown before sign-in), so that one stays the server's closed screen. A form field sent twice keeps only the last value (app#3623, filed by the app wave); the CLI cannot trigger it, because axios sends one JSON object, and Task 2 row 2 pins that by asserting the whole body with `toEqual`.
- **Sign-in never errors server-side** and older servers ignore both fields, so there is no version check. Send both fields with whichever scope list is being tried (app#3598, 2026-12-16 19:48).
- **sa-gemi's security read (cli#299 comment, 2026-12-16 22:17, quoted):** "the CLI should narrow the OAuth `scope` itself whenever areas are requested (defence in depth, not only the settings hint), and validate/encode workspace references (prefer id or slug over names: spaces, apostrophes, commas and accents make the app drop the whole hint)."
- **Peter's go (cli#299 comment, 2026-12-16 19:06, quoted):** "scoped device login becomes the default whenever a CLI is available: `solidactions login` gains scope/workspace/expiry flags that send a narrower scope plus pre-fill hints to POST /oauth/device/code; `solidactions key link` stays for CI/headless/other integrations; `solidactions ai init` skills and docs default agents to scoped login."
- **Names (PM, mail 7ab6aeb2, 2026-12-17):** `--areas`, `--expires`, `key link` are approved. The workspace flag is `--allow-workspaces` (it must not read like the existing `--workspace`, which picks the CLI's workspace after sign-in and stays unchanged).
- **Installed skills (PM, mail 7ab6aeb2):** the teaching text goes in an inline block in this repo, written by `ai init`. The `solidactions-examples` skills (pinned by `EXAMPLES_REF`) get a follow-up issue, filed by the manager, not a task here.
- No secret is ever printed: not a key, not a token, not the device code.
- Static checks only on this box: `npm run build` (runs `tsc` and the manifest generator). There is no prettier or eslint script in `package.json`. No test is run locally; CI (`check.yml`) runs them.
- Existing style: 4-space indent, single quotes, `chalk` for output, errors as `console.error(chalk.red(...))` then `process.exit(1)`.

Secret-bearing host paths this plan's code reads: `~/.solidactions/config.json` and `./.solidactions/config.json` (host only, in `key link`; the key in them is never read or printed by the new code).

Verify data: a free app slot's dev stack (`sa-dev-<slot>`, contains app v0.379.0 or later; check `git merge-base --is-ancestor <app merge 2fa51bcaf> HEAD` in that slot) and a user with at least two workspaces, one of whose slug is known. The smoke runs the built CLI (`npm run build`) with `--host <stack url>`... note `--host` is hidden but works; the qa cleanroom uses `SOLIDACTIONS_HOST`. Credentials for qa go in `creds-scoped-cli-login` as usual. The browser consent screen is driven by qa (UI). The `key link` URL is opened against the same stack.

## Invariants (must never happen, with every route and the sweep that proves it)

1. **A sign-in is never wider than asked.** Routes: (a) the narrowed scope lists only the areas named, with `:edit` only when `edit` was named; (b) when areas are named and the server answers `invalid_scope`, the CLI stops and says so, and never retries with the coarse older lists (they cannot express "read only"); (c) `login --areas` is refused next to any key source; (d) the `settings` text and the scope are built from the same parsed request, so they cannot disagree. Sweep: Task 1's property test builds both from the same random requests and asserts every `<area>-e` has `<area>:edit` and no area appears in the scope that is not in the text.
2. **A workspace reference the server would drop never reaches the server.** Route: the one parser (`parseAllowWorkspaces`) is the only producer, and it refuses anything outside `A-Za-z0-9._-`, empty, longer than 64 characters, or more than 10. Sweep: the property test feeds random strings and asserts either a refusal or a `settings` text matching `^[A-Za-z0-9._~-]{1,512}$`.
3. **A secret is never printed.** Routes: `key link` prints a link with no key in it; `login` output adds only the "asked for" line (areas, workspace references, a session length). Sweep: Task 2's and Task 1's tests assert stdout and stderr never contain the key, token or device code the fake server hands out.
4. **A malformed request is a refusal with one clear line, not a silent drop.** Every parser error is a `ScopedLoginError` whose message is one line, names the bad value (control characters removed, cut at 40 characters), and names the fix.

## Review Focus

1. `--areas docs` with no level asks for read only, and `--areas docs:edit,docs:read` is refused (the server would open the screen closed).
2. A workspace name with a space, apostrophe, comma or accent (`Acme Inc`, `O'Brien`) is refused with the "use its id or slug, `solidactions workspace list`" line, and nothing is requested from the server.
3. An old server that rejects the fine scope names while areas were asked ends in the "this server cannot narrow a sign-in" line, with exactly one request made.
4. `--allow-workspaces all,acme` is refused (the server closes the screen), and so is any scoped flag next to `--api-key`, `--stdin` or a positional key.
5. The two `key link` and `login` vocabularies differ: login `--expires` is `1h|1d|7d|30d`, key link `--expires` is `30d|90d|1y`. Each refuses the other's extra values with the list of its own.

---

## Frozen contract (every consumer's brief quotes this verbatim)

File `src/utils/scoped-login.ts` exports exactly:

```ts
export const AREAS = ['deploy', 'runs', 'env', 'crews', 'docs', 'databases'] as const;
export type Area = (typeof AREAS)[number];
export type Level = 'read' | 'edit';
export interface AreaRequest { area: Area; level: Level }
export interface AllowWorkspaces { refs: string[]; all: boolean }
export interface ScopedLoginRequest {
    areas: AreaRequest[];            // canonical AREAS order, one entry per area
    workspaces: AllowWorkspaces;     // { refs: [], all: false } when not asked
    sessionSeconds?: number;         // 3600 | 86400 | 604800 | 2592000
}
export class ScopedLoginError extends Error {}
export const SESSION_LENGTHS: Readonly<Record<string, number>>;   // { '1h': 3600, '1d': 86400, '7d': 604800, '30d': 2592000 }
export const KEY_EXPIRIES: readonly ['30d', '90d', '1y'];

export function parseAreas(text: string): AreaRequest[];                 // throws ScopedLoginError
export function parseAllowWorkspaces(text: string): AllowWorkspaces;     // throws ScopedLoginError
export function parseSessionLength(text: string): number;                // throws ScopedLoginError
/** undefined when none of the three flags was given. */
export function buildScopedLoginRequest(flags: { areas?: string; allowWorkspaces?: string; expires?: string }): ScopedLoginRequest | undefined;
/** 'docs-e~env-r~w-acme' or undefined when the request names nothing. Throws when longer than 512. */
export function settingsText(request: ScopedLoginRequest): string | undefined;
/** 'docs:read docs:edit env:read workspace:read' (canonical area order, `workspace:read` last). */
export function narrowedScope(areas: AreaRequest[]): string;
/** The body fields to add to POST /oauth/device/code: { settings?, session_seconds? }. */
export function deviceCodeHints(request: ScopedLoginRequest): { settings?: string; session_seconds?: number };
/** One or two plain lines telling the person what was asked for. */
export function describeScopedLogin(request: ScopedLoginRequest): string[];
/** `<host>/settings/api-keys` or `<host>/settings/api-keys?new=<settings>`. `host` has no trailing slash. */
export function keyLinkUrl(host: string, spec: { areas?: string; allowWorkspaces?: string; expires?: string; name?: string }): string;  // throws ScopedLoginError
```

`login.ts` gains `LoginSecretOptions.scopedFlags?: boolean` (Task 2). `deviceLogin(options, scoped?: ScopedLoginRequest)` and `requestDeviceCode(host, request?: ScopedLoginRequest)` (Task 2). A contract that must change after the freeze: STOP comment on every open card that uses it.

Open PRs touching these files (`gh pr list --state open`, 2026-12-17): none.

Sweep greps pasted (run 2026-12-17 on this branch):
- callers of `requestDeviceCode`: `src/commands/device-login.ts`; tests `tests/device-login-scope-fallback.test.ts`, `tests/device-login-egress-import.test.ts`, `tests/database-device-auth-contract.test.ts` (the second argument is optional, so they stay valid).
- readers of the hint text: `tests/connect-link-ability-hint.test.ts` (lines 28, 39), `tests/env-reveal-ability-hint.test.ts` (lines 28-31, 60) read "Settings → API keys" / "API keys".
- tests reading `src/commands/login.ts` / `README.md` as text: `tests/readme-contract.test.ts` (reads README).

---

### Task 1: The scoped-login module and `solidactions key link` (cli#299)

**Depends on:** none.

**Files (file scope — the only paths this task may touch):**
- Create: `src/utils/scoped-login.ts`
- Create: `src/commands/key-link.ts`
- Modify: `src/index.ts` (only: one import line next to the other command imports, near line 37, and a new `key` command group registered right after the `connection` group, near line 1105)
- Create: `tests/scoped-login.test.ts`
- Create: `tests/key-link.test.ts`

**Interfaces:**
- Consumes: `plainText` from `src/utils/connect-link.ts`; `resolveConfig`, `DEFAULT_HOST` from `src/utils/config.ts`; `displayHost` from `src/utils/host-display.ts`.
- Produces: everything in "Frozen contract" above, plus `keyLink(options: { areas?: string; allowWorkspaces?: string; expires?: string; name?: string }): void` in `src/commands/key-link.ts`.

- [ ] **Step 1: Write the failing tests** `tests/scoped-login.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import {
    AREAS, ScopedLoginError, buildScopedLoginRequest, deviceCodeHints, keyLinkUrl, narrowedScope,
    parseAllowWorkspaces, parseAreas, parseSessionLength, settingsText,
} from '../src/utils/scoped-login';

describe('parseAreas', () => {
    it('defaults a bare area to read and keeps canonical order', () => {
        expect(parseAreas('docs,env:edit')).toEqual([
            { area: 'env', level: 'edit' },
            { area: 'docs', level: 'read' },
        ]);
    });
    it('accepts case and spaces around pieces, and the same area twice at the same level', () => {
        expect(parseAreas(' Docs:READ , docs:read ')).toEqual([{ area: 'docs', level: 'read' }]);
    });
    it.each(['', ' , ', 'docs,,env', 'apps', 'docs:write', 'docs:edit,docs:read', 'docs:read:edit'])('refuses %j with one line', (text) => {
        let message = '';
        try { parseAreas(text); } catch (e) { expect(e).toBeInstanceOf(ScopedLoginError); message = (e as Error).message; }
        expect(message).not.toBe('');
        expect(message).not.toContain('\n');
    });
    it('names the areas in the refusal', () => {
        expect(() => parseAreas('apps')).toThrow(/deploy, runs, env, crews, docs, databases/);
    });
});

describe('parseAllowWorkspaces', () => {
    it('takes ids and slugs', () => {
        expect(parseAllowWorkspaces('acme,01JB-test.2')).toEqual({ refs: ['acme', '01JB-test.2'], all: false });
    });
    it('takes all', () => {
        expect(parseAllowWorkspaces('ALL')).toEqual({ refs: [], all: true });
    });
    it.each(['all,acme', 'Acme Inc', "O'Brien", 'a,b,,', 'café', 'a~b', 'x'.repeat(65), '', 'a,b,c,d,e,f,g,h,i,j,k'])('refuses %j', (text) => {
        expect(() => parseAllowWorkspaces(text)).toThrow(ScopedLoginError);
    });
    it('tells a person with a name to use the id or slug, and strips control characters from the echo', () => {
        try { parseAllowWorkspaces('Acme\u001b[2J Inc'); throw new Error('no refusal'); } catch (e) {
            const message = (e as Error).message;
            expect(message).toMatch(/id or slug/);
            expect(message).toMatch(/solidactions workspace list/);
            expect(message).not.toContain('\u001b');
        }
    });
});

describe('parseSessionLength', () => {
    it('maps the four lengths', () => {
        expect(['1h', '1d', '7d', '30d'].map(parseSessionLength)).toEqual([3600, 86400, 604800, 2592000]);
    });
    it.each(['90d', '1y', '2h', '', '3600'])('refuses %j and names the four', (text) => {
        expect(() => parseSessionLength(text)).toThrow(/1h, 1d, 7d, 30d/);
    });
});

describe('buildScopedLoginRequest', () => {
    it('is undefined when no flag was given', () => {
        expect(buildScopedLoginRequest({})).toBeUndefined();
    });
    it('builds from the three flags', () => {
        expect(buildScopedLoginRequest({ areas: 'docs:edit', allowWorkspaces: 'acme', expires: '1d' })).toEqual({
            areas: [{ area: 'docs', level: 'edit' }],
            workspaces: { refs: ['acme'], all: false },
            sessionSeconds: 86400,
        });
    });
    it('an empty flag value is a refusal, not "not given"', () => {
        expect(() => buildScopedLoginRequest({ areas: '' })).toThrow(ScopedLoginError);
    });
});

describe('settingsText, narrowedScope, deviceCodeHints', () => {
    it('writes areas then workspaces, joined by ~', () => {
        const request = buildScopedLoginRequest({ areas: 'env:edit,docs', allowWorkspaces: 'acme,beta' })!;
        expect(settingsText(request)).toBe('env-e~docs-r~w-acme~w-beta');
        expect(narrowedScope(request.areas)).toBe('env:read env:edit docs:read workspace:read');
    });
    it('writes w-all', () => {
        expect(settingsText(buildScopedLoginRequest({ allowWorkspaces: 'all' })!)).toBe('w-all');
    });
    it('a session length alone sends only session_seconds', () => {
        expect(deviceCodeHints(buildScopedLoginRequest({ expires: '7d' })!)).toEqual({ session_seconds: 604800 });
    });
    it('sends both hints together', () => {
        expect(deviceCodeHints(buildScopedLoginRequest({ areas: 'runs', expires: '1h' })!)).toEqual({ settings: 'runs-r', session_seconds: 3600 });
    });
});

// Invariants 1 and 2: the text and the scope come from one request, and nothing the server
// would drop gets through. Deterministic: a seeded generator, no Math.random.
function generator(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
    };
}

describe('sweep: generated requests', () => {
    const SAFE = /^[A-Za-z0-9._~-]{1,512}$/;
    const validRefs = ['acme', 'ok.1', 'a_b', '01JB-test', 'x'.repeat(64), 'w2'];
    const badRefs = ['Acme Inc', "o'b", 'a;b', 'é', 'a~b', 'x'.repeat(65), 'a b', ''];
    const badAreas = ['apps', 'tools', 'docs:write', 'docs:read:edit', ''];

    function build(next: () => number, spoil: boolean) {
        const chosen = AREAS.filter(() => next() < 0.5);
        const areaPieces = chosen.map((area) => `${area}${['', ':read', ':edit'][Math.floor(next() * 3)]}`);
        const refs = validRefs.filter(() => next() < 0.4);
        if (spoil) {
            if (next() < 0.5) areaPieces.push(badAreas[Math.floor(next() * badAreas.length)]);
            else refs.push(badRefs[Math.floor(next() * badRefs.length)]);
        }
        return {
            areas: areaPieces.length > 0 ? areaPieces.join(',') : undefined,
            allowWorkspaces: refs.length > 0 ? refs.join(',') : undefined,
            expires: '1h',
        };
    }

    it('every well-formed request is accepted, safe, and its text matches its scope', () => {
        const next = generator(12345);
        let mixed = 0;
        for (let i = 0; i < 2000; i++) {
            const flags = build(next, false);
            const request = buildScopedLoginRequest(flags)!;   // expires is always given, so never undefined
            const text = settingsText(request) as string | undefined;
            const levels = new Set(request.areas.map((a) => a.level));
            if (levels.size === 2) mixed++;
            if (text === undefined) continue;
            expect(text).toMatch(SAFE);
            const scope = narrowedScope(request.areas).split(' ');
            expect(scope[scope.length - 1]).toBe('workspace:read');
            for (const piece of text.split('~').filter((p) => !p.startsWith('w-'))) {
                const [area, flag] = piece.split('-');
                expect(scope).toContain(`${area}:read`);
                expect(scope.includes(`${area}:edit`)).toBe(flag === 'e');
            }
            expect(scope.filter((s) => s.endsWith(':edit')).length).toBe(request.areas.filter((a) => a.level === 'edit').length);
            expect(scope.filter((s) => s.endsWith(':read') && s !== 'workspace:read').length).toBe(request.areas.length);
        }
        // Each generated request picks about 3 of 6 areas with a fair level coin, so most of the
        // ~1,750 requests with two or more areas mix levels; 100 is far below that.
        expect(mixed).toBeGreaterThan(100);
    });

    it('a request with one spoiled piece is refused with a ScopedLoginError, never sent on', () => {
        const next = generator(777);
        let refused = 0;
        for (let i = 0; i < 2000; i++) {
            const flags = build(next, true);
            try {
                buildScopedLoginRequest(flags);
            } catch (e) {
                expect(e).toBeInstanceOf(ScopedLoginError);
                refused++;
            }
        }
        // Every spoiled piece is in the refused sets above, so every request is refused.
        expect(refused).toBe(2000);
    });

    it('a mixed read and edit request keeps each area at its own level, and one area at two levels is refused', () => {
        const request = buildScopedLoginRequest({ areas: 'docs:edit,env:read,runs' })!;
        expect(settingsText(request)).toBe('runs-r~env-r~docs-e');
        expect(narrowedScope(request.areas)).toBe('runs:read env:read docs:read docs:edit workspace:read');
        expect(() => buildScopedLoginRequest({ areas: 'docs:edit,docs:read' })).toThrow(ScopedLoginError);
    });
});

describe('keyLinkUrl', () => {
    it('is the plain page with nothing asked', () => {
        expect(keyLinkUrl('https://app.example.test', {})).toBe('https://app.example.test/settings/api-keys');
    });
    it('builds ?new= from areas, workspaces, expiry and name', () => {
        expect(keyLinkUrl('https://app.example.test', { areas: 'docs:edit,env', allowWorkspaces: 'acme', expires: '90d', name: 'CI deploy key' }))
            .toBe('https://app.example.test/settings/api-keys?new=env-r~docs-e~w-acme~exp-90d~n-CI_deploy_key');
    });
    it('refuses the login-only lengths and an unsafe name', () => {
        expect(() => keyLinkUrl('https://h.test', { expires: '1h' })).toThrow(/30d, 90d, 1y/);
        expect(() => keyLinkUrl('https://h.test', { name: 'a~b' })).toThrow(ScopedLoginError);
        expect(() => keyLinkUrl('https://h.test', { name: 'x'.repeat(41) })).toThrow(ScopedLoginError);
    });
    it('refuses a joined text over 512 even when the areas and workspaces alone fit', () => {
        const refs = Array.from({ length: 7 }, (_, i) => String(i).repeat(64)).join(',');   // 7 x 66 + 6 = 468
        expect(() => keyLinkUrl('https://h.test', { allowWorkspaces: refs })).not.toThrow();
        expect(() => keyLinkUrl('https://h.test', { allowWorkspaces: refs, expires: '90d' })).not.toThrow();   // 476
        expect(() => keyLinkUrl('https://h.test', { allowWorkspaces: refs, expires: '90d', name: 'x'.repeat(40) })).toThrow(/too long/);   // 519
    });
});
```

Add `tests/key-link.test.ts`: spawn the built CLI (`dist/index.js`, `npm run build` first) the way `tests/login-help-hidden-flags.test.ts` does, with `HOME` set to an empty temp dir and `SOLIDACTIONS_HOST=http://127.0.0.1:9` (nothing listens there: proves it is offline). Rows: (a) `key link --areas docs:edit --allow-workspaces acme` exits 0 and stdout contains `http://127.0.0.1:9/settings/api-keys?new=docs-e~w-acme`; (b) `key link` with no flags prints the plain `/settings/api-keys` link; (c) `key link --areas apps` exits 1, stderr has one `error:` line naming the areas, stdout empty; (d) with `SOLIDACTIONS_API_KEY=sk-test-secret-123` set, stdout and stderr never contain `sk-test-secret-123`; (e) `key --help` lists `link`.

- [ ] **Step 2: Expected RED.** Every row fails on the base because `../src/utils/scoped-login` does not exist (import error) and `key link` is an unknown command (exit 1 with "unknown command"). The developer hands back an expected-RED table naming each row and that reason. Nothing is run locally.

- [ ] **Step 3: Implement** `src/utils/scoped-login.ts`.

```ts
import { plainText } from './connect-link';

export const AREAS = ['deploy', 'runs', 'env', 'crews', 'docs', 'databases'] as const;
export type Area = (typeof AREAS)[number];
export type Level = 'read' | 'edit';
export interface AreaRequest { area: Area; level: Level }
export interface AllowWorkspaces { refs: string[]; all: boolean }
export interface ScopedLoginRequest {
    areas: AreaRequest[];
    workspaces: AllowWorkspaces;
    sessionSeconds?: number;
}

export class ScopedLoginError extends Error {}

export const SESSION_LENGTHS: Readonly<Record<string, number>> = { '1h': 3600, '1d': 86400, '7d': 604800, '30d': 2592000 };
export const KEY_EXPIRIES = ['30d', '90d', '1y'] as const;

const WORKSPACE_REF = /^[A-Za-z0-9._-]{1,64}$/;
const KEY_NAME = /^[A-Za-z0-9 ._-]{1,40}$/;
const MAX_WORKSPACES = 10;
const MAX_SETTINGS_LENGTH = 512;

/** A bad value, shown back: control characters removed, cut at 40 characters. */
function shown(value: string): string {
    const clean = plainText(value).replace(/\s+/g, ' ');
    return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
}

export function parseAreas(text: string): AreaRequest[] {
    const pieces = text.split(',').map((p) => p.trim());
    if (pieces.some((p) => p === '')) {
        throw new ScopedLoginError(`--areas needs at least one area, for example --areas docs:edit,env. Areas: ${AREAS.join(', ')}.`);
    }
    const chosen = new Map<Area, Level>();
    for (const piece of pieces) {
        const parts = piece.split(':');
        const name = parts[0].toLowerCase();
        const levelWord = (parts[1] ?? 'read').toLowerCase();
        if (parts.length > 2 || !(AREAS as readonly string[]).includes(name)) {
            throw new ScopedLoginError(`"${shown(piece)}" is not an area. Areas: ${AREAS.join(', ')}; add :read or :edit (read is the default).`);
        }
        if (levelWord !== 'read' && levelWord !== 'edit') {
            throw new ScopedLoginError(`"${shown(piece)}" has no such level. Use :read or :edit (read is the default).`);
        }
        const previous = chosen.get(name as Area);
        if (previous !== undefined && previous !== levelWord) {
            throw new ScopedLoginError(`${name} is named twice with different levels. Name it once, as ${name}:read or ${name}:edit.`);
        }
        chosen.set(name as Area, levelWord);
    }
    return AREAS.filter((area) => chosen.has(area)).map((area) => ({ area, level: chosen.get(area) as Level }));
}

export function parseAllowWorkspaces(text: string): AllowWorkspaces {
    const refs = text.split(',').map((r) => r.trim());
    if (refs.length === 0 || refs.some((r) => r === '')) {
        throw new ScopedLoginError('--allow-workspaces needs workspace ids or slugs separated by commas, or all.');
    }
    const hasAll = refs.some((r) => r.toLowerCase() === 'all');
    if (hasAll) {
        if (refs.length > 1) {
            throw new ScopedLoginError('--allow-workspaces all cannot be combined with named workspaces. Use all alone, or name the workspaces.');
        }
        return { refs: [], all: true };
    }
    for (const ref of refs) {
        if (!WORKSPACE_REF.test(ref)) {
            throw new ScopedLoginError(`The workspace "${shown(ref)}" cannot go in a sign-in request. Use its id or slug (letters, digits, dot, dash and underscore only); \`solidactions workspace list\` shows them.`);
        }
    }
    const unique = [...new Set(refs)];
    if (unique.length > MAX_WORKSPACES) {
        throw new ScopedLoginError(`--allow-workspaces takes at most ${MAX_WORKSPACES} workspaces; use all, or sign in again for the rest.`);
    }
    return { refs: unique, all: false };
}

export function parseSessionLength(text: string): number {
    const seconds = Object.prototype.hasOwnProperty.call(SESSION_LENGTHS, text) ? SESSION_LENGTHS[text] : undefined;
    if (seconds === undefined) {
        throw new ScopedLoginError(`"${shown(text)}" is not a session length. Use one of: ${Object.keys(SESSION_LENGTHS).join(', ')}.`);
    }
    return seconds;
}

export function buildScopedLoginRequest(flags: { areas?: string; allowWorkspaces?: string; expires?: string }): ScopedLoginRequest | undefined {
    if (flags.areas === undefined && flags.allowWorkspaces === undefined && flags.expires === undefined) {
        return undefined;
    }
    const request: ScopedLoginRequest = {
        areas: flags.areas === undefined ? [] : parseAreas(flags.areas),
        workspaces: flags.allowWorkspaces === undefined ? { refs: [], all: false } : parseAllowWorkspaces(flags.allowWorkspaces),
    };
    if (flags.expires !== undefined) {
        request.sessionSeconds = parseSessionLength(flags.expires);
    }
    settingsText(request);   // fail now on an over-long text, before any prompt or request
    return request;
}

export function settingsText(request: ScopedLoginRequest): string | undefined {
    const pieces = request.areas.map((a) => `${a.area}-${a.level === 'edit' ? 'e' : 'r'}`);
    if (request.workspaces.all) {
        pieces.push('w-all');
    } else {
        pieces.push(...request.workspaces.refs.map((ref) => `w-${ref}`));
    }
    if (pieces.length === 0) {
        return undefined;
    }
    const text = pieces.join('~');
    if (text.length > MAX_SETTINGS_LENGTH) {
        throw new ScopedLoginError('That request is too long to send. Name fewer workspaces.');
    }
    return text;
}

export function narrowedScope(areas: AreaRequest[]): string {
    const scopes: string[] = [];
    for (const { area, level } of areas) {
        scopes.push(`${area}:read`);
        if (level === 'edit') {
            scopes.push(`${area}:edit`);
        }
    }
    scopes.push('workspace:read');
    return scopes.join(' ');
}

export function deviceCodeHints(request: ScopedLoginRequest): { settings?: string; session_seconds?: number } {
    const hints: { settings?: string; session_seconds?: number } = {};
    const settings = settingsText(request);
    if (settings !== undefined) hints.settings = settings;
    if (request.sessionSeconds !== undefined) hints.session_seconds = request.sessionSeconds;
    return hints;
}

const LENGTH_WORDS: Record<number, string> = { 3600: '1 hour', 86400: '1 day', 604800: '7 days', 2592000: '30 days' };

export function describeScopedLogin(request: ScopedLoginRequest): string[] {
    const parts: string[] = [];
    if (request.areas.length > 0) {
        parts.push(request.areas.map((a) => `${a.area} (${a.level === 'edit' ? 'read and edit' : 'read'})`).join(', '));
    }
    if (request.workspaces.all) parts.push('workspaces: all');
    else if (request.workspaces.refs.length > 0) parts.push(`workspaces: ${request.workspaces.refs.join(', ')}`);
    if (request.sessionSeconds !== undefined) parts.push(`session: ${LENGTH_WORDS[request.sessionSeconds]}`);
    return [
        `Asking for: ${parts.join('; ')}.`,
        'The sign-in page opens with these chosen. You can still change them or deny before approving.',
    ];
}

export function keyLinkUrl(host: string, spec: { areas?: string; allowWorkspaces?: string; expires?: string; name?: string }): string {
    const base = `${host}/settings/api-keys`;
    const request = buildScopedLoginRequest({ areas: spec.areas, allowWorkspaces: spec.allowWorkspaces });
    const pieces: string[] = [];
    const text = request ? settingsText(request) : undefined;
    if (text !== undefined) pieces.push(text);
    if (spec.expires !== undefined) {
        if (!(KEY_EXPIRIES as readonly string[]).includes(spec.expires)) {
            throw new ScopedLoginError(`"${shown(spec.expires)}" is not a key length. Use one of: ${KEY_EXPIRIES.join(', ')}.`);
        }
        pieces.push(`exp-${spec.expires}`);
    }
    if (spec.name !== undefined) {
        if (!KEY_NAME.test(spec.name.trim())) {
            throw new ScopedLoginError('--name takes up to 40 letters, digits, spaces, dots, dashes or underscores.');
        }
        pieces.push(`n-${spec.name.trim().replace(/ /g, '_')}`);
    }
    if (pieces.length === 0) {
        return base;
    }
    const joined = pieces.join('~');
    if (joined.length > MAX_SETTINGS_LENGTH) {   // the app ignores a longer text and opens the page blank
        throw new ScopedLoginError('That request is too long for a key link. Name fewer workspaces or a shorter name.');
    }
    return `${base}?new=${encodeURIComponent(joined)}`;
}
```

`src/commands/key-link.ts`:

```ts
import chalk from 'chalk';
import { resolveConfig, DEFAULT_HOST } from '../utils/config';
import { displayHost } from '../utils/host-display';
import { ScopedLoginError, keyLinkUrl } from '../utils/scoped-login';

export function keyLink(options: { areas?: string; allowWorkspaces?: string; expires?: string; name?: string }): void {
    let url: string;
    try {
        const host = displayHost((resolveConfig()?.config.host ?? DEFAULT_HOST).replace(/\/+$/, ''));
        url = keyLinkUrl(host, options);
    } catch (error) {
        if (error instanceof ScopedLoginError) {
            console.error(chalk.red(`error: ${error.message}`));
            process.exit(1);
        }
        throw error;
    }
    console.log(url);
    console.error(chalk.gray(
        'Open the link, check what is ticked, and create the key. It is shown once; give it to `solidactions login --api-key` or `--stdin`.',
    ));
}
```

The link is the only thing on stdout (so a script can capture it); the guidance line goes to stderr. Register in `src/index.ts`:

```ts
const key = program.command('key').description('Make links for API keys (CI, headless and other integrations)');
key
    .command('link')
    .description('Print a ready-made API key link with the areas, workspaces and length already chosen (offline; the key is made in the browser)')
    .option('--areas <list>', 'Areas to pre-select, comma-separated, each with :read (default) or :edit: deploy, runs, env, crews, docs, databases')
    .option('--allow-workspaces <list>', 'Workspace ids or slugs the key may use, comma-separated, or all')
    .option('--expires <length>', 'Key length to pre-select: 30d, 90d or 1y')
    .option('--name <name>', 'Name for the key (up to 40 letters, digits, spaces, dots, dashes, underscores)')
    .action((options) => {
        keyLink(options);
    });
```

(`resolveConfig()` is offline: it reads env and the two config files only. If `resolveConfig` can throw on a bad host, the developer lets that error surface the way other offline commands do; no new handling.)

- [ ] **Step 4: Static checks.** `npm run build` (tsc must pass; it also regenerates the command manifest, which is git-ignored output under `dist/`). Check `git status --short` shows only this task's paths. Tests are proved by the PR's CI on the pushed head.
- [ ] **Step 5: Report (do not commit)** every changed path, the expected-RED table, and `git diff --stat` / `wc -l` of the new files (cap about 1000 lines).

---

### Task 2: `solidactions login --areas / --allow-workspaces / --expires` (cli#299)

**Depends on:** Task 1 (committed first).

**Files (file scope — the only paths this task may touch):**
- Modify: `src/commands/device-login.ts` (the import block at the top, lines 1-12, for `../utils/scoped-login`; `requestDeviceCode` lines 70-96; `deviceLogin` lines 154-165)
- Modify: `src/commands/login.ts` (the import block for `keyLinkUrl`; `LoginSecretOptions` and `resolveLoginApiKey` lines 49-95; the "API key is required" hint at line 564)
- Modify: `src/index.ts` (the import block, lines 1-60, for `chalk` if absent, `ScopedLoginError`, `ScopedLoginRequest` and `buildScopedLoginRequest`; and the `login` command block, lines 214-249). Task 1 owned this file before; Task 2 starts only after Task 1 is committed
- Create: `tests/login-scoped-flags.test.ts`
- Create: `tests/device-login-scoped-request.test.ts`
- Create: `docs/decisions/0007-in-test-http-server-seam-scoped-login.md` (the seam entry below; Task 4 adds its row's line numbers to it, so Task 4 also lists it)
- Modify: `tests/login-help-hidden-flags.test.ts` (one new `it` in the "browser-first sign-in (cli#275)" describe, lines 51+: help lists the three new flags)

**Interfaces:**
- Consumes (from Task 1, exact): `ScopedLoginRequest`, `ScopedLoginError`, `buildScopedLoginRequest`, `narrowedScope`, `deviceCodeHints`, `describeScopedLogin`, `keyLinkUrl` from `src/utils/scoped-login.ts`.
- Produces: `requestDeviceCode(host: string, request?: ScopedLoginRequest): Promise<DeviceCodeResponse>`; `deviceLogin(options, scoped?: ScopedLoginRequest): Promise<void>`; `LoginSecretOptions.scopedFlags?: boolean`.

- [ ] **Step 1: Write the failing tests.** `tests/device-login-scoped-request.test.ts` uses the real in-process server pattern of `tests/device-login-scope-fallback.test.ts` (copy its `startServer`). Rows:
  1. No request: the first body has `scope` equal to today's fine list and no `settings`/`session_seconds` keys (guards against changing plain `login`).
  2. `buildScopedLoginRequest({ areas: 'docs:edit,env', allowWorkspaces: 'acme', expires: '1d' })`: the whole body is asserted with `toEqual` (so its keys are exactly `client_id`, `scope`, `settings`, `session_seconds`; app#3623 cannot be triggered), and it is `scope: 'env:read docs:read docs:edit workspace:read'`, `settings: 'env-r~docs-e~w-acme'`, `session_seconds: 86400`, and nothing wider (no `connections:request`, no `env:reveal`, no `deploy`).
  3. Workspace-only request (`allowWorkspaces: 'acme'`): the scope is today's fine list, `settings` is `w-acme`.
  4. Workspace-only request against a server answering `invalid_scope` to the first two lists: the third request still carries `settings: 'w-acme'` (hints go with every list tried).
  5. Areas requested, server answers `invalid_scope` once: rejects with a `ScopedLoginError` whose message contains "cannot narrow a sign-in", and the server saw exactly one request (invariant 1b).
  6. Areas requested, server answers 400 `invalid_client`: the original axios error rethrows (not swallowed).

  `tests/login-scoped-flags.test.ts` spawns `dist/index.js` (as `tests/login-help-hidden-flags.test.ts` does; `npm run build` first) with an empty `HOME`, `SOLIDACTIONS_HOST` pointing at an in-process server that records every request. Rows: (a) `login --areas apps --global` exits 1 with one `error:` line naming the areas and the server saw **zero** requests; (b) `login --allow-workspaces "Acme Inc" --global` exits 1, "id or slug", zero requests; (c) `login --api-key sk-x --areas docs --global`, `login --stdin --areas docs`, and `login sk-x --expires 1d` each exit 1 with the "belong to the browser sign-in" line and zero requests, and stderr never contains `sk-x`; (d) `login --areas docs:edit --allow-workspaces acme --expires 1d --global`: the server's `/oauth/device/code` got the Row-2 body, stdout contains the "Asking for:" line and the bare verification address, and (server then answers `expired_token` to end it) stdout/stderr never contain the fake `device_code` value.

- [ ] **Step 2: Expected RED.** (1) passes on base (it pins today's behaviour, and is there to stay green). Rows 2-6 fail because `requestDeviceCode` ignores a second argument (the body has no `settings`, the scope is the coarse list); row 5 fails because the base retries four times. `login-scoped-flags` rows fail because the flags are unknown options (commander exits 1 with "unknown option", but zero requests and the message differ: assert the specific wording). The help row fails because the flags are not listed.

- [ ] **Step 3: Implement.**

`device-login.ts`:

```ts
import { ScopedLoginError, ScopedLoginRequest, deviceCodeHints, describeScopedLogin, narrowedScope } from '../utils/scoped-login';

export async function requestDeviceCode(host: string, request?: ScopedLoginRequest): Promise<DeviceCodeResponse> {
    const narrowed = request !== undefined && request.areas.length > 0;
    const lists = narrowed ? [narrowedScope(request.areas)] : CLI_SCOPE_LISTS;
    const hints = request ? deviceCodeHints(request) : {};
    for (let i = 0; ; i++) {
        try {
            const response = await axios.post(`${host}/oauth/device/code`, {
                client_id: CLI_OAUTH_CLIENT_ID,
                scope: lists[i],
                ...hints,
            });
            return response.data;
        } catch (e: any) {
            const invalidScope = e?.response?.status === 400 && e.response.data?.error === 'invalid_scope';
            if (invalidScope && narrowed) {
                // The older lists cannot say "read only", so retrying with them would sign in wider than asked.
                throw new ScopedLoginError(
                    'This SolidActions server cannot narrow a sign-in to chosen areas yet, and a wider sign-in would give more than you asked for. '
                    + 'Run `solidactions login` without --areas, or use `solidactions key link --areas ...` for a key.',
                );
            }
            if (invalidScope && i < lists.length - 1) {
                continue;
            }
            throw e;
        }
    }
}
```

Update the doc comment above it to say "at most 4 requests (1 when areas were asked for)". In `deviceLogin(options, scoped?)`: after `console.log(chalk.blue('Requesting device authorization...'))` call `requestDeviceCode(host, scoped)` inside a `try`; on `ScopedLoginError` print `chalk.red('error: …')` and `process.exit(1)`; after the code is received, before the "To finish signing in" lines, print `describeScopedLogin(scoped)` in gray when `scoped` is set. Never print the device code.

`login.ts`: extend `LoginSecretOptions` with `scopedFlags?: boolean`, and in `resolveLoginApiKey`, right after the existing `--device` check:

```ts
if (options.scopedFlags && anyKeySource) {
    throw new Error(
        '--areas, --allow-workspaces and --expires belong to the browser sign-in and cannot be combined with a key. '
        + 'Drop them to sign in with the key, or drop the key to sign in with the browser. '
        + 'For a key with chosen areas, run `solidactions key link --areas ...`.',
    );
}
```

At `login.ts:564` replace the bare link with: `Generate an API key at: <keyLinkUrl(displayHost(host), {})>` and one more gray line, ``Or sign in with the browser: `solidactions login` (add `--areas docs:edit` to ask for less).``

`index.ts` login block: add

```ts
.option('--areas <list>', 'Ask for less: sign in with only these areas, each with :read (default) or :edit: deploy, runs, env, crews, docs, databases')
.option('--allow-workspaces <list>', 'Pre-select the workspaces the sign-in may use: ids or slugs, comma-separated, or all')
.option('--expires <length>', 'Pre-select the session length: 1h, 1d, 7d or 30d')
```

and in the action, before `resolveLoginApiKey`: 

```ts
let scoped: ScopedLoginRequest | undefined;
try {
    scoped = buildScopedLoginRequest({ areas: options.areas, allowWorkspaces: options.allowWorkspaces, expires: options.expires });
} catch (error) {
    if (error instanceof ScopedLoginError) {
        console.error(chalk.red(`error: ${error.message}`));
        process.exit(1);
    }
    throw error;
}
```

pass `scopedFlags: scoped !== undefined` into `resolveLoginApiKey`, and `await deviceLogin(options, scoped)`. Order matters: flags are validated before the key source check, before any prompt, before any request. The developer reads how an `Error` thrown by `resolveLoginApiKey` reaches the user today (`tests/login-secret-input.test.ts`) and keeps that path for the new key-source error. `--areas`' `--help` text goes under the existing options. The existing `--workspace` option and the `-w` global are untouched.

- [ ] **Step 3b: Write `docs/decisions/0007-in-test-http-server-seam-scoped-login.md`** from the "Test doubles" section above, copying the shape of `docs/decisions/0006-in-test-http-server-seam-app-preview.md`. Its `Ruling:` line is `the PM (chief), mail 472e5a32-1b60-4598-95a7-5bd339bc6e61 (2026-12-17)`, quoting the sentence above. List each of this task's rows by title with its line range once the test files are written.
- [ ] **Step 4: Static checks.** `npm run build`. Check that `git status --short` shows only this task's paths.
- [ ] **Step 5: Report (do not commit)**: changed paths (tests and sources separately), the expected-RED table, line counts.

---

### Task 3: Hints that name the scoped route (cli#299)

**Depends on:** Task 1 (the hint text names `solidactions key link`, which Task 1 adds; landing Task 3 alone would teach a command that does not exist). Runs in parallel with Task 2 after Task 1 is committed. Its paths overlap neither Task 1 nor Task 2.

**Files (file scope — the only paths this task may touch):**
- Modify: `src/utils/api.ts` (the two 403 hints, lines 189-218)
- Modify: `tests/connect-link-ability-hint.test.ts` (lines 28, 39)
- Modify: `tests/env-reveal-ability-hint.test.ts` (lines 28-31, 60)

**Interfaces:**
- Consumes: nothing.
- Produces: hint texts. The dedupe markers change to `solidactions key link`.

**Binding wording** (the link-first doctrine of app#3563 "Link-first pass", Peter's go 7a5a2ab1: "Every place that sends a person to the UI by hand should lead with the link tool"):
- `env:reveal`: ``The 'env:reveal' ability grants plaintext disclosure of secret values. Re-run `solidactions login` and tick "Show secret values" on the consent screen, or run `solidactions key link --areas env:edit` for a ready-made API key link, tick "Show secret values" there, and `solidactions login --api-key` with that key.``
- `connections:request`: ``Connect links need the 'connections:request' ability. Run `solidactions login` again to get it, or run `solidactions key link` for a ready-made API key link, check 'connections:request' there, and `solidactions login --api-key` with that key.``

The "already added" guard becomes `message.includes('solidactions key link')` for env:reveal and keeps `Connect links need` for the other.

- [ ] **Step 1: Update the tests first.** In both test files replace the `'Settings → API keys'` / `/API keys/` expectations with `solidactions key link` (and in the two "twice" rows, count occurrences of `solidactions key link`: still 1). Add to each file one row asserting the message no longer contains `Settings →`.
- [ ] **Step 2: Expected RED.** The changed rows fail on the base: the base message says "Settings → API keys" and does not contain `solidactions key link`.
- [ ] **Step 3: Implement** the two hint strings and guards in `api.ts`.
- [ ] **Step 4: Static checks.** `npm run build`. Premise grep, shown in the report: `rg -n "Settings → API keys" src tests` must return no hit. This is a reversed behaviour: the readers grep is also `rg -n "API keys" src tests README.md` (README hits are Task 4's).
- [ ] **Step 5: Report (do not commit)**: changed paths, expected-RED table, both greps with their output.

---

### Task 4: Agent guidance and README (cli#299)

**Depends on:** Task 2 and Task 3 (the wording names Task 2's flags and Task 3's hints; waiting also keeps `README.md` single-owner).

**Files (file scope — the only paths this task may touch):**
- Create: `src/utils/sign-in-guide.ts`
- Modify: `src/commands/ai-init.ts` (import and one `upsertMarkerSection` call beside `APP_GUIDE`, lines 9 and 110)
- Modify: `README.md` (section "`solidactions login` flags", lines 344-359, and one new short section "### `solidactions key link`" right after it)
- Create: `tests/sign-in-guide.test.ts`
- Modify: `tests/deploy-app-files.test.ts` (one new row in the `describe('ai init', ...)` block at line 331, beside the rows at lines 332, 363 and 374: it uses that file's existing server and `SOLIDACTIONS_RAW_CONTENT_BASE_URL` seam, decision 0005; the file's `ai init` rows are at most 8, check the count before adding)
- Modify: `docs/decisions/0007-in-test-http-server-seam-scoped-login.md` (Task 2 created it; add this row's title and line range)

**Interfaces:**
- Consumes: the flag names from Task 2 (`--areas`, `--allow-workspaces`, `--expires`) and `key link` from Task 1.
- Produces: `export const SIGN_IN_GUIDE_MARKER = 'SolidActions Sign-in'` and `export const SIGN_IN_GUIDE: string`.

**Content of `SIGN_IN_GUIDE`** (starts with `## Signing the CLI in`; short, imperative; no secrets; the exact text is the developer's to write under these binding lines):
1. With a terminal and a person present: run `solidactions login --areas <only what the task needs>` (areas `deploy`, `runs`, `env`, `crews`, `docs`, `databases`, each `:read` by default or `:edit`), add `--allow-workspaces <id-or-slug>` when one workspace is enough and `--expires 1h|1d|7d|30d`. Show the person the address and code the command prints and wait; never ask them to paste a secret.
2. Use workspace ids or slugs, never names with spaces; `solidactions workspace list` shows them.
3. Ask for the least the task needs. A person who wants more can change it on the sign-in page.
4. For CI, headless machines or another integration, run `solidactions key link --areas ... --expires 30d` and hand the person the link it prints; the key is made in the browser and given to `solidactions login --api-key` or `--stdin`.
5. With the SolidActions MCP connected, ask for the link with `connection_address(kind="key")` (same settings text: `docs-e~env-r~w-<workspace>`).
6. Never put a key in a file, a command line you echo, or a chat.

README: under the login flags add three bullets for `--areas`, `--allow-workspaces`, `--expires` (with the `1h|1d|7d|30d` list and "refused next to a key"); a new `### solidactions key link` section with the four options (`--areas`, `--allow-workspaces`, `--expires 30d|90d|1y`, `--name`), "offline: prints a link, makes no key"; and the sentence "To ask for less, `solidactions login --areas docs` signs in with only docs, read-only."

- [ ] **Step 1: Write the failing tests** `tests/sign-in-guide.test.ts`: (a) `SIGN_IN_GUIDE` contains `solidactions login --areas`, `--allow-workspaces`, `--expires`, `solidactions key link`, `connection_address`, and `solidactions workspace list`, and contains none of `sk-`, `Bearer`, `Settings →`; (b) every flag and command it names exists in the built CLI: spawn `dist/index.js login --help` and `key link --help` and assert each named flag is listed (guards drift); (c) README names `--areas`, `--allow-workspaces`, `--expires` under the login flags section and has a `solidactions key link` section, using the `markdownSection` helper idea from `tests/readme-contract.test.ts` (copy the helper; do not import it); (d) the `ai init` row goes in `tests/deploy-app-files.test.ts`, not in `tests/sign-in-guide.test.ts`: copy the shape of its row at line 363 ('writes the service-worker and pop-up limits into the AI helper file'): run `ai init --claude` through the built binary with `SOLIDACTIONS_RAW_CONTENT_BASE_URL` pointing at that file's server, then assert the written `CLAUDE.md` contains the `SolidActions Sign-in` marker block with `solidactions login --areas` and `solidactions key link`, exactly once after a second run. No source-text assertion, and no new server.
- [ ] **Step 2: Expected RED.** Every row fails on the base: `../src/utils/sign-in-guide` does not exist, README lacks the flags and section, and the `ai init` row in `tests/deploy-app-files.test.ts` finds no `SolidActions Sign-in` block because `ai-init.ts` lacks the call.
- [ ] **Step 3: Implement** the guide, the `ai-init.ts` call (`upsertMarkerSection(targetFile, SIGN_IN_GUIDE_MARKER, SIGN_IN_GUIDE);` right after the `APP_GUIDE` line, and nothing else changes there) and the README text.
- [ ] **Step 4: Static checks.** `npm run build`; `git status --short` shows only this task's paths.
- [ ] **Step 5: Report (do not commit)**: paths, expected-RED table, line counts.

---

## Test doubles (every in-test HTTP server, named; decision entry 0007)

This repo allows a hand-written in-test HTTP server only by a recorded PM ruling per call site (`docs/decisions/0003`, `0005`, `0006`). No decision covers the existing `tests/device-login-scope-fallback.test.ts` server either. This wave adds these call sites, and ruled by the PM (`chief`), mail 472e5a32-1b60-4598-95a7-5bd339bc6e61 (2026-12-17): "decision 0007 accepted in the shape of 0006, for exactly the servers named in the plan's Test doubles section (…); answers copied from the app contract (app#3602, v0.379.0); each records the request body and asserts it whole. 0005 extended by the one ai init row. Real-route proof stays in verify's live smoke (scoped login against the dev stack, consent screen recorded)." Each server below records the request body and its rows assert it whole:

1. `tests/device-login-scoped-request.test.ts`, `startServer` (in-process, real socket, copied in shape from `tests/device-login-scope-fallback.test.ts`; that file's own server is named in the same entry as a pre-existing call site, retroactively). It answers `POST /oauth/device/code` only. Answers, copied from the app contract (`app/Http/Controllers/Cli/OAuth/DeviceAuthorizationController.php` and Passport's device-code response; RFC 8628 §3.2): 200 `{ device_code, user_code, verification_uri, expires_in, interval }`; 400 `{ error: 'invalid_scope', error_description }`; 400 `{ error: 'invalid_client' }`. It records each JSON body.
2. `tests/login-scoped-flags.test.ts`, one recording server behind the built binary (`dist/index.js`, temp `HOME`, `SOLIDACTIONS_HOST`). Answers: the same device-code bodies, `POST /oauth/token` 400 `{ error: 'expired_token' }` (RFC 8628 §3.5, ends the poll), and `GET` of the workspace lookup route answering `[]` where the row needs it (the row names the route it copies from `src/utils/workspace-lookup.ts`). It also counts requests, so the refusal rows can assert zero.
3. The `ai init` row in `tests/deploy-app-files.test.ts` (Task 4): it uses the server already ruled by decision 0005 (`GET /raw/*` answering `'stub content'` for GitHub's raw content, through `SOLIDACTIONS_RAW_CONTENT_BASE_URL`). Entry 0007 extends 0005 by naming that one new row; the double is not new.

`tests/key-link.test.ts` and the Task 1 rows use no server (nothing listens on the host they point at, which is the offline proof). The live proof is the wave's verify smoke and the qa cleanroom against the real stack.

Entry 0007 (written in Task 2, its Task 4 row's line numbers added in Task 4) follows the shape of 0006: Status, Date, Issue (cli#299), Ruling, Context, Decision (the call sites above with their files, line ranges and answers), the rows that depend on each server, "not seams" (`runCli`-style spawners and `HOME` isolation), and "a later wave needs its own entry".

## Order and parallelism

Task 1 first (it freezes the contract; the key link command rides with it so `src/index.ts` has one owner at a time). Then Tasks 2 and 3 run at once on disjoint paths (Task 2: `device-login.ts`, `login.ts`, `index.ts`, two new tests, one help test; Task 3: `api.ts` and two hint tests). Task 4 waits for both. No two open cards ever share a path.

## Rulings made while planning (each with cost if wrong)

- Ruling: the login workspace flag is `--allow-workspaces`, not `--workspaces`/`--workspace` — the existing `--workspace` (and global `-w`) mean something else, and commander drops a colliding option silently (`src/index.ts` lines 175-181) — cost: a flag rename in Task 1/2/4.
- Ruling: a bare area means read only, `docs:edit` means read and edit — least privilege, and the server's levels are only `r`/`e` — cost: one default changed.
- Ruling: when areas are asked and the server rejects the fine scope names, the CLI stops instead of falling back to the coarse lists — the coarse lists cannot say read only, so a fallback signs in wider than asked (invariant 1) — cost: users of an old server see a refusal and run plain `login`.
- Ruling: a narrowed sign-in omits `connections:request` and `env:reveal` — neither is an area, and both widen — cost: someone who wants connect links runs plain `login`.
- Ruling: `key link` accepts the same six areas as login, not `peg` or `apps` — those are not CLI sign-in areas; `connection_address(kind="key")` covers them via MCP — cost: one longer area list later.
- Ruling: `key link --expires` takes the key vocabulary (`30d|90d|1y`, the app's `ConnectionSettings::EXPIRES`) and `login --expires` the session vocabulary (`1h|1d|7d|30d`) — they are different server fields — cost: none if the app changes both lists, which the manager would then file.
- Ruling: parseAreas refuses an empty piece (`docs,,env`) like parseAllowWorkspaces does — one rule for both lists (plan review N3) — cost: none.
- Ruling: `key link` prints only the link on stdout and its guidance on stderr — scripts capture the link — cost: one line moved.

## Follow-ups (not in this wave)

- app#3599: the in-app guide (`app/Mcp/Tools/WorkflowsGuideTool.php`) still teaches the unscoped `login --global --device` and "Settings → API keys"; wording follow-up for the app repo, raised by plan review S5; app#3633, filed for it, was closed as a duplicate of app#3599 (PM, mail 472e5a32). Done after the CLI release.
- cli#300: teach the same sign-in text in the `solidactions-examples` skills and helper files, then bump `EXAMPLES_REF` (PM, mail 7ab6aeb2). Filed in this repo because issues are disabled in `solidactions-examples`; linked from cli#299. Waits for the CLI release that has the new flags.

## Self-review (run 2026-12-17)

- Spec coverage: cli#299 asks for (1) an offline helper that builds `/settings/api-keys?new=...` — Task 1; (2) `login.ts` and the 401/403 hints point at the pre-scoped link — Tasks 2 and 3; (3) `ai init` skills and docs teach `connection_address` and the CLI helper — Task 4 (inline block; examples repo is a follow-up issue the manager files). Peter's go adds scoped `login` flags — Task 2. sa-gemi's two points (narrow `scope` itself; validate/encode workspace refs) — Task 1 (`narrowedScope`, `parseAllowWorkspaces`) and Task 2 (sent).
- Placeholder scan: none. Task 4's guide text is bounded by six binding lines; the exact prose is the developer's.
- Type consistency: `ScopedLoginRequest`, `AllowWorkspaces`, `buildScopedLoginRequest` flags (`allowWorkspaces`) match across tasks; the commander option `--allow-workspaces` arrives as `options.allowWorkspaces`.
- Files: every task has an exhaustive Files list; the only shared path (`src/index.ts`) is owned by Task 1 and then Task 2 in order; no task commits.
- Premises quoted: `src/commands/device-login.ts:81-84` posts `{ client_id, scope: CLI_SCOPE_LISTS[i] }`; `src/commands/login.ts:564` is the bare link; `src/utils/api.ts:195,212` hold "Settings → API keys"; `src/index.ts:175-181` documents the `--workspace` collision; `app/Mcp/Support/ConnectionSettings.php:27` `EXPIRES = ['30d', '90d', '1y']`, `:31` `MAX_WORKSPACES = 10`, `:62` splits on `~`.
- Digest: no `docs/dev-shop-digest.md` entry is planned. Anything found at build goes on the scope ladder.
