/**
 * `solidactions key link` prints a ready-made API-key settings link (cli#299).
 *
 * Offline by construction: the command only resolves config (env + files)
 * and formats a URL, so the tests point SOLIDACTIONS_HOST at
 * http://127.0.0.1:9 (nothing listens there) with an empty temp HOME — any
 * network attempt would fail instead of silently succeeding.
 *
 * Test-double policy: spawns the real built CLI binary (dist/index.js) and
 * asserts on exit status, stdout and stderr — same approach as
 * tests/login-help-hidden-flags.test.ts.
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI_BINARY = path.resolve(__dirname, '../dist/index.js');
const OFFLINE_HOST = 'http://127.0.0.1:9';
// A fake key: asserts the command never prints credential material.
const FAKE_KEY = 'sk-test-never-print-abc123';

let home: string;
let cwd: string;

beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-key-link-'));
    home = path.join(root, 'home');
    cwd = path.join(root, 'work');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
});

function keyLink(args: string[], extraEnv: NodeJS.ProcessEnv = {}, useOfflineHost = true): { stdout: string; stderr: string; status: number | null } {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, HOME: home, NO_COLOR: '1', SOLIDACTIONS_NO_AGENT_NUDGES: '1' };
    delete childEnv.FORCE_COLOR;
    delete childEnv.SOLIDACTIONS_HOST;
    delete childEnv.SOLIDACTIONS_API_KEY;
    delete childEnv.SOLIDACTIONS_WORKSPACE_ID;
    Object.assign(childEnv, extraEnv);
    if (useOfflineHost && childEnv.SOLIDACTIONS_HOST === undefined) {
        childEnv.SOLIDACTIONS_HOST = OFFLINE_HOST;
    }
    const result = childProcess.spawnSync(process.execPath, [CLI_BINARY, ...args], {
        cwd,
        env: childEnv,
        encoding: 'utf8',
        timeout: 15_000,
    });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

describe('solidactions key link (cli#299)', () => {
    it('CLI is built', () => {
        expect(fs.existsSync(CLI_BINARY)).toBe(true);
    });

    it('(a) prints the pre-selected link for areas and workspaces', () => {
        const result = keyLink(['key', 'link', '--areas', 'docs:edit', '--allow-workspaces', 'acme']);
        expect(result.status).toBe(0);
        expect(result.stdout).toContain(`${OFFLINE_HOST}/settings/api-keys?new=docs-e~w-acme`);
    });

    it('(b) prints the plain page link with no flags', () => {
        const result = keyLink(['key', 'link']);
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe(`${OFFLINE_HOST}/settings/api-keys`);
    });

    it('(c) refuses an unknown area on stderr with exit 1 and empty stdout', () => {
        const result = keyLink(['key', 'link', '--areas', 'apps']);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('error:');
        expect(result.stderr).toMatch(/deploy, runs, env, crews, docs, databases/);
        expect(result.stderr.trim().split('\n')).toHaveLength(1);
    });

    it('(d) never prints the API key from the environment', () => {
        const result = keyLink(['key', 'link', '--areas', 'docs'], { SOLIDACTIONS_API_KEY: FAKE_KEY });
        expect(result.status).toBe(0);
        expect(result.stdout).not.toContain(FAKE_KEY);
        expect(result.stderr).not.toContain(FAKE_KEY);
    });

    it('(e) key --help lists the link subcommand', () => {
        const result = keyLink(['key', '--help']);
        expect(result.status).toBe(0);
        expect(result.stdout).toMatch(/^\s+link \[options\]\s+Print a ready-made/m);
    });

    it('(f) falls back to the default host when the stored key has no host', () => {
        // A global config file with a key but no host: mergeConfigs
        // (src/utils/config.ts) resolves host to '' for this shape, so the
        // command must fall back to DEFAULT_HOST instead of printing a
        // relative link. No SOLIDACTIONS_HOST is set, so the file is the
        // only config source; the command makes no server call either way.
        fs.mkdirSync(path.join(home, '.solidactions'), { recursive: true });
        fs.writeFileSync(path.join(home, '.solidactions', 'config.json'), JSON.stringify({ apiKey: FAKE_KEY }));
        const result = keyLink(['key', 'link'], {}, false);
        expect(result.status).toBe(0);
        expect(result.stdout.trim()).toBe('https://app.solidactions.com/settings/api-keys');
        expect(result.stdout).not.toContain(FAKE_KEY);
        expect(result.stderr).not.toContain(FAKE_KEY);
    });
});
