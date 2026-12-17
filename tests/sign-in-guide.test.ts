/**
 * The sign-in guide agents read (cli#299, Task 4): `SIGN_IN_GUIDE`
 * teaches the scoped login flags and the key link, `ai init` writes it
 * into the AI helper file, and the README documents the flags.
 *
 * No mocks, stubs or fakes: reads the real `SIGN_IN_GUIDE` export and
 * the real README, and spawns the real built binary (`dist/index.js`,
 * `npm run build` first) with a temp HOME and
 * `SOLIDACTIONS_NO_AGENT_NUDGES=1`, as in
 * tests/doc-pull-fetch-failed.test.ts. No test strings contain control
 * bytes.
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { SIGN_IN_GUIDE, SIGN_IN_GUIDE_MARKER } from '../src/utils/sign-in-guide';

const CLI_BINARY = path.resolve(__dirname, '../dist/index.js');
const README = fs.readFileSync(path.resolve(__dirname, '../README.md'), 'utf8');

// Copied from tests/readme-contract.test.ts (do not import it): slice the
// README from a heading to the next level-2 heading.
function markdownSection(markdown: string, heading: string): string {
    const start = markdown.indexOf(heading);
    expect(start, `missing ${heading}`).toBeGreaterThanOrEqual(0);
    const next = markdown.indexOf('\n## ', start + heading.length);
    return markdown.slice(start, next === -1 ? undefined : next);
}

let home: string;

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sign-in-guide-'));
});

afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
});

function help(args: string[]): { stdout: string; status: number | null } {
    const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        HOME: home,
        NO_COLOR: '1',
        SOLIDACTIONS_NO_AGENT_NUDGES: '1',
    };
    delete childEnv.FORCE_COLOR;
    delete childEnv.SOLIDACTIONS_HOST;
    delete childEnv.SOLIDACTIONS_API_KEY;
    delete childEnv.SOLIDACTIONS_WORKSPACE_ID;
    const result = childProcess.spawnSync(process.execPath, [CLI_BINARY, ...args, '--help'], {
        env: childEnv,
        encoding: 'utf8',
        timeout: 15_000,
    });
    return { stdout: result.stdout, status: result.status };
}

describe('sign-in guide (cli#299)', () => {
    it('CLI is built', () => {
        expect(fs.existsSync(CLI_BINARY)).toBe(true);
    });

    it('(a) teaches the scoped flags, the key link and the lookup routes, with no secrets', () => {
        expect(SIGN_IN_GUIDE_MARKER).toBe('SolidActions Sign-in');
        expect(SIGN_IN_GUIDE.startsWith('## Signing the CLI in')).toBe(true);
        for (const phrase of [
            'solidactions login --areas',
            '--allow-workspaces',
            '--expires',
            'solidactions key link',
            'connection_address',
            'solidactions workspace list',
        ]) {
            expect(SIGN_IN_GUIDE).toContain(phrase);
        }
        for (const forbidden of ['sk-', 'Bearer', 'Settings →']) {
            expect(SIGN_IN_GUIDE).not.toContain(forbidden);
        }
    });

    it('(b) every flag and command the guide names exists in the built CLI', () => {
        const login = help(['login']);
        expect(login.status).toBe(0);
        for (const flag of ['--areas', '--allow-workspaces', '--expires']) {
            expect(login.stdout).toContain(flag);
        }
        const link = help(['key', 'link']);
        expect(link.status).toBe(0);
        for (const flag of ['--areas', '--allow-workspaces', '--expires']) {
            expect(link.stdout).toContain(flag);
        }
        const workspaceList = help(['workspace', 'list']);
        expect(workspaceList.status).toBe(0);
        expect(workspaceList.stdout).toContain('Usage: solidactions workspace list [options]');
    });

    it('(c) the README documents the scoped flags under the login flags and has a key link section', () => {
        // Cut at the key link heading: without the cut the key link
        // section's own bullets would satisfy these assertions.
        const loginFlags = markdownSection(README, '### `solidactions login` flags').split(
            '### `solidactions key link`',
        )[0];
        // The bullets' own lead-ins, not the bare flag names: the bare
        // names also occur in the key link section and the ask-for-less
        // sentence, so they cannot isolate the login bullets.
        for (const bullet of [
            '- `--areas` — ask for less',
            '- `--allow-workspaces` — pre-select the workspaces the sign-in may use',
            '- `--expires 1h|1d|7d|30d`',
        ]) {
            expect(loginFlags).toContain(bullet);
        }
        // End at the next same- or higher-level heading so later sections
        // can never satisfy these assertions.
        const keyLinkFull = markdownSection(README, '### `solidactions key link`');
        const nextHeading = keyLinkFull.search(/\n### |\n## /);
        const keyLink = nextHeading === -1 ? keyLinkFull : keyLinkFull.slice(0, nextHeading);
        for (const flag of ['--areas', '--allow-workspaces', '--expires', '--name']) {
            expect(keyLink).toContain(flag);
        }
        expect(keyLink).toContain('Offline');
    });

    it('(d) says another area needs a new sign-in, not a change on the page', () => {
        expect(SIGN_IN_GUIDE).not.toContain('wants more can change it');
        expect(SIGN_IN_GUIDE).toContain('sign in again with that area');
        expect(SIGN_IN_GUIDE).toContain('narrow any of it on the sign-in page');
    });
});
