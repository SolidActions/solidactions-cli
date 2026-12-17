/**
 * `solidactions login --areas/--allow-workspaces/--expires` (cli#299, Task 2).
 *
 * Spawns the real built CLI binary (`dist/index.js`, `npm run build` first)
 * against a real in-process HTTP server (decision 0007) with an empty temp
 * HOME — the same approach as tests/login-help-hidden-flags.test.ts — and
 * asserts on exit status, stdout, stderr and the bodies the server
 * recorded. `SOLIDACTIONS_NO_AGENT_NUDGES=1` keeps the binary from starting
 * an update worker, as in tests/doc-pull-fetch-failed.test.ts. No mocks,
 * stubs or fakes.
 */
import * as childProcess from 'child_process';
import * as fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const CLI_BINARY = path.resolve(__dirname, '../dist/index.js');

interface RecordedRequest {
    url: string | undefined;
    body: Record<string, unknown>;
}

interface DeviceCodeAnswer {
    status: number;
    body: unknown;
}

// The device-code answer every row uses unless it overrides it: interval
// 0.001, as the sibling device-flow tests do, so the token poll's one
// sleep is ~1ms and the row stays far inside vitest's per-test budget.
function acceptedCodeBody(): DeviceCodeAnswer {
    return {
        status: 200,
        body: {
            device_code: 'device-code-not-printed-1',
            user_code: 'USER-CODE-1',
            verification_uri: 'https://example.test/device',
            expires_in: 600,
            interval: 0.001,
        },
    };
}

function startServer(deviceCodeAnswer?: DeviceCodeAnswer): Promise<{ server: http.Server; host: string; requests: RecordedRequest[] }> {
    const requests: RecordedRequest[] = [];
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            const body = raw ? JSON.parse(raw) : {};
            requests.push({ url: req.url, body });
            if (req.url === '/oauth/device/code') {
                const answer = deviceCodeAnswer ?? acceptedCodeBody();
                res.writeHead(answer.status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(answer.body));
            } else if (req.url === '/oauth/token') {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'expired_token' }));
            } else {
                // No other route is part of the contract: record the request
                // and answer 500 with an empty body, so an unexpected call
                // breaks the request-count assertions instead of looking
                // like an app answer.
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({}));
            }
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as AddressInfo).port;
            resolve({ server, host: `http://127.0.0.1:${port}`, requests });
        });
    });
}

let home: string;
let cwd: string;
const servers: http.Server[] = [];

beforeEach(() => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-login-scoped-'));
    home = path.join(root, 'home');
    cwd = path.join(root, 'work');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
});

afterEach(async () => {
    fs.rmSync(path.dirname(home), { recursive: true, force: true });
    await Promise.all(
        servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        })),
    );
});

async function runLogin(
    args: string[],
    serverHost: string,
    extraEnv: NodeJS.ProcessEnv = {},
): Promise<{ stdout: string; stderr: string; status: number | null }> {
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
    Object.assign(childEnv, { SOLIDACTIONS_HOST: serverHost }, extraEnv);
    // childProcess.spawn, not spawnSync: spawnSync blocks the test process's
    // event loop, so the in-process recording server can never answer the
    // child and the child hangs until the timeout kills it. The async child
    // leaves the loop free to serve the server while the CLI runs, the same
    // shape as runCli in tests/connection-connect.test.ts. stdin is closed
    // at once, as spawnSync's `input: ''` did. The 15 s kill fires inside
    // vitest's 30 s per-test budget below, so a hung child fails with its
    // captured output instead of a bare timeout; the server answers
    // interval 0.001, so the poll's one sleep is ~1ms and rows finish far
    // inside either budget.
    return new Promise((resolve, reject) => {
        const child = childProcess.spawn(process.execPath, [CLI_BINARY, ...args], {
            cwd,
            env: childEnv,
        });
        if (child.stdin) {
            child.stdin.end('');
        }
        let stdout = '';
        let stderr = '';
        if (child.stdout) {
            child.stdout.on('data', (chunk) => {
                stdout += chunk;
            });
        }
        if (child.stderr) {
            child.stderr.on('data', (chunk) => {
                stderr += chunk;
            });
        }
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`CLI timed out. stdout: ${stdout} stderr: ${stderr}`));
        }, 15_000);
        child.on('close', (status) => {
            clearTimeout(timer);
            resolve({ stdout, stderr, status });
        });
        child.on('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

async function withServer(deviceCodeAnswer?: DeviceCodeAnswer): Promise<{ host: string; requests: RecordedRequest[] }> {
    const started = await startServer(deviceCodeAnswer);
    servers.push(started.server);
    return { host: started.host, requests: started.requests };
}

describe('solidactions login scoped flags (cli#299)', () => {
    it('CLI is built', () => {
        expect(fs.existsSync(CLI_BINARY)).toBe(true);
    });

    // The rows below spawn the built CLI: the 30 s per-test budget covers a
    // slow CI box spawning node (vitest's default is 10 s), while the 15 s
    // kill inside runLogin fails a hung child first with its captured output.
    it('(a) refuses an unknown area on stderr with exit 1, empty stdout and zero requests', async () => {
        const { host, requests } = await withServer();

        const result = await runLogin(['login', '--areas', 'apps', '--global'], host);

        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr.trim().split('\n')).toHaveLength(1);
        expect(result.stderr).toMatch(/^error: /);
        expect(result.stderr).toMatch(/deploy, runs, env, crews, docs, databases/);
        expect(requests).toHaveLength(0);
    }, 30_000);

    it('(b) refuses a workspace name on stderr with exit 1 and zero requests', async () => {
        const { host, requests } = await withServer();

        const result = await runLogin(['login', '--allow-workspaces', 'Acme Inc', '--global'], host);

        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
        expect(result.stderr).toMatch(/id or slug/);
        expect(requests).toHaveLength(0);
    }, 30_000);

    it('(c) refuses scoped flags next to a key with the belong-to-the-browser line, zero requests, never printing the key', async () => {
        for (const args of [
            ['login', '--api-key', 'sk-x', '--areas', 'docs', '--global'],
            ['login', '--stdin', '--areas', 'docs'],
            ['login', 'sk-x', '--expires', '1d'],
        ]) {
            const { host, requests } = await withServer();

            const result = await runLogin(args, host);

            expect(result.status).toBe(1);
            expect(result.stderr).toMatch(/belong to the browser sign-in/);
            expect(result.stdout).not.toContain('sk-x');
            expect(result.stderr).not.toContain('sk-x');
            expect(requests).toHaveLength(0);
        }
    }, 30_000);

    it('(d) signs in scoped: the device-code request carries the narrowed body, stdout shows the ask and the address, the fake code is never printed', async () => {
        const { host, requests } = await withServer();

        // Note: --areas docs:edit,env (not bare docs:edit) so the request
        // body is exactly the Row-2 body asserted whole below.
        const result = await runLogin(
            ['login', '--areas', 'docs:edit,env', '--allow-workspaces', 'acme', '--expires', '1d', '--global'],
            host,
        );

        expect(requests).toHaveLength(2);
        expect(requests[0].url).toBe('/oauth/device/code');
        expect(requests[0].body).toEqual({
            client_id: '9f1b6e2a-9c1e-4b6e-8f0a-6c9f2b1e7d4c',
            scope: 'env:read docs:read docs:edit workspace:read',
            settings: 'env-r~docs-e~w-acme',
            session_seconds: 86400,
        });
        expect(result.stdout).toContain('Asking for:');
        expect(result.stdout).toContain('https://example.test/device');
        expect(result.stdout).not.toContain('device-code-not-printed-1');
        expect(result.stderr).not.toContain('device-code-not-printed-1');
        // The server answers expired_token to end the poll.
        expect(result.status).toBe(1);
    }, 30_000);

    it('(e) stops after one request when the server cannot narrow the areas', async () => {
        const { host, requests } = await withServer({
            status: 400,
            body: {
                error: 'invalid_scope',
                error_description: 'The requested scope is invalid, unknown, or malformed',
            },
        });

        const result = await runLogin(['login', '--areas', 'docs', '--global'], host);

        expect(result.status).toBe(1);
        expect(result.stderr.trim().split('\n')).toHaveLength(1);
        expect(result.stderr).toMatch(/^error: /);
        expect(result.stderr).toContain('cannot narrow a sign-in');
        expect(requests).toHaveLength(1);
    }, 30_000);
});
