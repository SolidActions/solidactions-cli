/**
 * `schedule set` prints the tight-schedule heads-up from the answer of its own
 * POST (cli#308, Task 4).
 *
 * Test-double policy (PM ruling, mail 602493f3, 2026-12-18, "in the shape of
 * 0007"): the one in-test `http.createServer` below (`startServer`) answers as
 * the app over a real socket, and the real built binary (`dist/index.js`, run
 * `npm run build` first) is spawned against it with a temp HOME. The answer
 * bodies are copied from the app contract (app#3652 plan note;
 * ProjectApiController::setSchedule answers 201 `{ message, schedule, hints }`
 * and ScheduleCostHint builds each hint), never invented. The server records
 * every request and the rows assert them whole. No other double.
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scheduleSetHintLines } from '../src/commands/schedule-set';
import { writeGlobal } from './helpers';

const CLI = path.resolve(__dirname, '../dist/index.js');
const HEADER = 'Heads-up: a schedule runs more than 4 times an hour. This is only a note; nothing was refused or changed.';
const CRON = '*/2 * * * *';
const MESSAGE = `poller runs about 720 times a day (${CRON}). Every run costs credits, even one that finds nothing to do; a run waiting in SolidActions.sleep() or SolidActions.recv() costs nothing while it waits. To react to a change, start the run from your app with env.sa.workflows.start() instead of polling.`;
const GOOD_HINT = { code: 'tight_schedule', workflow: 'poller', cron: CRON, runs_per_day: 720, message: MESSAGE };
const SUCCESS_LINES = `Setting schedule for project "demo-app"...\nSchedule set successfully!\n  Cron: ${CRON}\n  Workflow: poller\n`;

interface Recorded {
    method: string;
    url: string;
    body: unknown;
}

/** The app stand-in: the project read, then the schedule POST answered with `postAnswer` (201), recorded whole. */
function startServer(postAnswer: unknown): Promise<{ server: http.Server; host: string; requests: Recorded[] }> {
    const requests: Recorded[] = [];
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            requests.push({ method: req.method ?? '', url: req.url ?? '', body: raw ? JSON.parse(raw) : null });
            const answer = (status: number, body: unknown) => {
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(body));
            };
            if (req.method === 'GET' && req.url === '/api/v1/projects/demo-app') return answer(200, { slug: 'demo-app' });
            if (req.method === 'POST' && req.url === '/api/v1/projects/demo-app/schedules') return answer(201, postAnswer);
            // Not part of the contract: breaks the request assertions instead of looking like an app answer.
            answer(500, {});
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, host: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests });
        });
    });
}

const scheduleAnswer = (extra: Record<string, unknown>) => ({
    message: 'Schedule set successfully.',
    schedule: { id: 7, cron: CRON, timezone: 'UTC', workflow_id: 3, enabled: true, enabled_override: null, yaml_enabled: null, next_run_at: null },
    ...extra,
});

let root: string;
let home: string;
const servers: http.Server[] = [];

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-schedule-set-hint-'));
    home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
});

afterEach(async () => {
    fs.rmSync(root, { recursive: true, force: true });
    await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
    })));
});

async function runScheduleSet(postAnswer: unknown, extraArgs: string[] = []) {
    const started = await startServer(postAnswer);
    servers.push(started.server);
    writeGlobal(home, { host: started.host, apiKey: 'test-key', workspaceId: 'workspace-1' });
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SOLIDACTIONS_NO_AGENT_NUDGES: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
    delete env.SOLIDACTIONS_HOST;
    delete env.SOLIDACTIONS_API_KEY;
    delete env.SOLIDACTIONS_WORKSPACE_ID;
    const result = await new Promise<{ stdout: string; stderr: string; status: number | null }>((resolve, reject) => {
        const child = spawn(process.execPath, [CLI, 'schedule', 'set', 'demo-app', CRON, '--workflow', 'poller', '--yes', ...extraArgs], { cwd: root, env });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (chunk) => { stdout += chunk; });
        child.stderr.on('data', (chunk) => { stderr += chunk; });
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`CLI timed out. stdout: ${stdout} stderr: ${stderr}`));
        }, 20_000);
        child.on('error', reject);
        child.on('close', (status) => { clearTimeout(timer); resolve({ stdout, stderr, status }); });
    });
    return { ...result, requests: started.requests };
}

/** The POST is the last request: the hint comes from its answer, never from a second request. */
function expectOnePostAndNothingAfter(requests: Recorded[], body: unknown): void {
    const posts = requests.filter((request) => request.method === 'POST');
    expect(posts).toEqual([{ method: 'POST', url: '/api/v1/projects/demo-app/schedules', body }]);
    expect(requests[requests.length - 1]).toEqual(posts[0]);
}

describe('scheduleSetHintLines (cli#308)', () => {
    it('gives the header and one line per hint for a good hints list', () => {
        expect(scheduleSetHintLines(scheduleAnswer({ hints: [GOOD_HINT] }))).toEqual([HEADER, `  ${MESSAGE}`]);
    });

    it.each([
        ['an answer with no hints field', scheduleAnswer({})],
        ['an empty hints list', scheduleAnswer({ hints: [] })],
        ['a hints field that is not a list', scheduleAnswer({ hints: 'nope' })],
        ['hints that are all malformed', scheduleAnswer({ hints: [{ code: 'tight_schedule', workflow: 'poller' }, 'x', null, { ...GOOD_HINT, code: 'other' }] })],
        ['a null answer', null],
    ])('gives no lines for %s', (_name, answer) => {
        expect(scheduleSetHintLines(answer)).toEqual([]);
    });
});

describe('solidactions schedule set prints the hint from its own answer (cli#308)', { timeout: 30_000 }, () => {
    it('CLI is built', () => {
        expect(fs.existsSync(CLI)).toBe(true);
    });

    it('prints the header and the server message after the success lines, with a blank line before, and exits 0', async () => {
        const run = await runScheduleSet(scheduleAnswer({ hints: [GOOD_HINT] }));

        expect(run.status).toBe(0);
        expect(run.stderr.trim()).toMatch(/^Workspace: workspace-1 \(workspace-1\) on http:\/\/127\.0\.0\.1:\d+$/);
        expect(run.stdout).toBe(`${SUCCESS_LINES}\n${HEADER}\n  ${MESSAGE}\n`);
        expectOnePostAndNothingAfter(run.requests, { cron: CRON, workflow: 'poller' });
    });

    it('prints no hint and exits 0 when the answer has no hints field (an older server)', async () => {
        const run = await runScheduleSet(scheduleAnswer({}));

        expect(run.status).toBe(0);
        expect(run.stderr.trim()).toMatch(/^Workspace: workspace-1 \(workspace-1\) on http:\/\/127\.0\.0\.1:\d+$/);
        expect(run.stdout).toBe(SUCCESS_LINES);
        expectOnePostAndNothingAfter(run.requests, { cron: CRON, workflow: 'poller' });
    });

    it('prints no hint and exits 0 when hints is malformed (entries missing fields, wrong code, not objects)', async () => {
        const run = await runScheduleSet(scheduleAnswer({ hints: [{ code: 'tight_schedule', workflow: 'poller' }, 'x', { ...GOOD_HINT, code: 'other' }] }));

        expect(run.status).toBe(0);
        expect(run.stderr.trim()).toMatch(/^Workspace: workspace-1 \(workspace-1\) on http:\/\/127\.0\.0\.1:\d+$/);
        expect(run.stdout).toBe(SUCCESS_LINES);
        expectOnePostAndNothingAfter(run.requests, { cron: CRON, workflow: 'poller' });
    });

    it('prints no hint and exits 0 when hints is not a list', async () => {
        const run = await runScheduleSet(scheduleAnswer({ hints: { code: 'tight_schedule' } }));

        expect(run.status).toBe(0);
        expect(run.stderr.trim()).toMatch(/^Workspace: workspace-1 \(workspace-1\) on http:\/\/127\.0\.0\.1:\d+$/);
        expect(run.stdout).toBe(SUCCESS_LINES);
        expectOnePostAndNothingAfter(run.requests, { cron: CRON, workflow: 'poller' });
    });

    it('prints no hint for a paused schedule, whose answer carries an empty hints list', async () => {
        const run = await runScheduleSet(scheduleAnswer({ hints: [] }), ['--paused']);

        expect(run.status).toBe(0);
        expect(run.stderr.trim()).toMatch(/^Workspace: workspace-1 \(workspace-1\) on http:\/\/127\.0\.0\.1:\d+$/);
        expect(run.stdout).toBe(`${SUCCESS_LINES}  Enabled: no (sticky override; survives redeploy)\n`);
        expectOnePostAndNothingAfter(run.requests, { cron: CRON, workflow: 'poller', enabled: false });
    });

    it('strips control characters from the server message before it reaches the terminal', async () => {
        const run = await runScheduleSet(scheduleAnswer({ hints: [{ ...GOOD_HINT, message: 'poller \u001b[31mruns\u001b[0m often\u0007' }] }));

        expect(run.status).toBe(0);
        expect(run.stdout).not.toContain('\u001b');
        expect(run.stdout).not.toContain('\u0007');
        expect(run.stdout).toContain('  poller [31mruns[0m often\n');
    });
});
