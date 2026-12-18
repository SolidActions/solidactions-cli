import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    fetchScheduleHints,
    scheduleHintsUrl,
} from '../src/commands/deploy';
import type { Config } from '../src/utils/config';

interface RecordedHintRequest {
    url: string;
    authorization: string | undefined;
    workspaceId: string | string[] | undefined;
}

// One small server function (decision 0008 names its line range): real
// sockets, the real fetchScheduleHints code path, answer bodies copied from
// the app contract (app#3652 plan note and correction: the `hints` list
// shape on GET /api/v1/projects/<slug>?include=hints). Every row asserts the
// recorded request whole. No other double: no vi.mock, no injected fake.
function startHintServer(
    onRequest: (req: http.IncomingMessage, res: http.ServerResponse) => void,
    options?: { neverRespond?: boolean },
): Promise<{ server: http.Server; port: number }> {
    const server = http.createServer((req, res) => {
        if (options?.neverRespond === true) {
            req.resume();
            onRequest(req, res);
            return;
        }
        onRequest(req, res);
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, port: (server.address() as { port: number }).port });
        });
    });
}

let server: http.Server;
let port: number;
let requests: RecordedHintRequest[] = [];
let statusCode = 200;
let rawBody: string | null = null;
let responseBody: unknown = {};

beforeAll(async () => {
    ({ server, port } = await startHintServer((req, res) => {
        requests.push({
            url: req.url ?? '',
            authorization: req.headers.authorization,
            workspaceId: req.headers['x-workspace-id'],
        });
        if (rawBody !== null) {
            res.writeHead(statusCode, { 'Content-Type': 'text/plain' });
            res.end(rawBody);
            return;
        }
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responseBody));
    }));
});

afterAll(() => new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
}));

beforeEach(() => {
    requests = [];
    statusCode = 200;
    rawBody = null;
    responseBody = {};
});

function config(): Config {
    return {
        host: `http://127.0.0.1:${port}`,
        apiKey: 'test-key',
        workspaceId: 'workspace-1',
    };
}

const HINT_MESSAGE = 'nightly runs about 720 times a day (*/2 * * * *). '
    + 'Every run costs credits, even one that finds nothing to do; '
    + 'a run waiting in SolidActions.sleep() or SolidActions.recv() costs nothing while it waits. '
    + 'To react to a change, start the run from your app with env.sa.workflows.start() instead of polling.';

describe('deploy tight-schedule hint request', () => {
    it('builds the project status URL with the hints include and an encoded slug', () => {
        expect(scheduleHintsUrl('http://h', 'my proj')).toBe(
            'http://h/api/v1/projects/my%20proj?include=hints',
        );
    });

    it('sends the hints request with the deploy authorization header and returns the parsed hints', async () => {
        responseBody = {
            slug: 'billing',
            hints: [
                {
                    code: 'tight_schedule',
                    workflow: 'nightly',
                    cron: '*/2 * * * *',
                    runs_per_day: 720,
                    message: HINT_MESSAGE,
                },
            ],
        };

        const hints = await fetchScheduleHints(config(), 'billing');

        expect(requests).toEqual([{
            url: '/api/v1/projects/billing?include=hints',
            authorization: 'Bearer test-key',
            workspaceId: 'workspace-1',
        }]);
        expect(hints).toEqual([{
            code: 'tight_schedule',
            workflow: 'nightly',
            cron: '*/2 * * * *',
            runsPerDay: 720,
            message: HINT_MESSAGE,
        }]);
    });

    it('returns [] for a 404 answer and never rejects', async () => {
        statusCode = 404;
        responseBody = { error: 'not found' };

        const hints = await fetchScheduleHints(config(), 'billing');

        expect(hints).toEqual([]);
        expect(requests).toEqual([{
            url: '/api/v1/projects/billing?include=hints',
            authorization: 'Bearer test-key',
            workspaceId: 'workspace-1',
        }]);
    });

    it('returns [] for a 500 answer and never rejects', async () => {
        statusCode = 500;
        responseBody = { error: 'boom' };

        const hints = await fetchScheduleHints(config(), 'billing');

        expect(hints).toEqual([]);
        expect(requests).toEqual([{
            url: '/api/v1/projects/billing?include=hints',
            authorization: 'Bearer test-key',
            workspaceId: 'workspace-1',
        }]);
    });

    it('returns [] for a non-JSON answer and never rejects', async () => {
        rawBody = 'this is not json';

        const hints = await fetchScheduleHints(config(), 'billing');

        expect(hints).toEqual([]);
        expect(requests).toEqual([{
            url: '/api/v1/projects/billing?include=hints',
            authorization: 'Bearer test-key',
            workspaceId: 'workspace-1',
        }]);
    });

    it('returns [] for an answer without hints and never rejects', async () => {
        responseBody = { slug: 'billing', status: 'deployed' };

        const hints = await fetchScheduleHints(config(), 'billing');

        expect(hints).toEqual([]);
        expect(requests).toEqual([{
            url: '/api/v1/projects/billing?include=hints',
            authorization: 'Bearer test-key',
            workspaceId: 'workspace-1',
        }]);
    });

    it('returns [] when the socket is closed and never rejects', async () => {
        const { server: doomed, port: doomedPort } = await startHintServer(() => {});
        await new Promise<void>((resolve, reject) => {
            doomed.close((error) => (error ? reject(error) : resolve()));
        });

        const hints = await fetchScheduleHints(
            { host: `http://127.0.0.1:${doomedPort}`, apiKey: 'test-key', workspaceId: 'workspace-1' },
            'billing',
        );

        expect(hints).toEqual([]);
    });

    it('returns [] when the server accepts and never answers', async () => {
        const { server: hangingServer, port: hangingPort } = await startHintServer(
            (req) => {
                requests.push({
                    url: req.url ?? '',
                    authorization: req.headers.authorization,
                    workspaceId: req.headers['x-workspace-id'],
                });
            },
            { neverRespond: true },
        );
        try {
            const hints = await fetchScheduleHints(
                { host: `http://127.0.0.1:${hangingPort}`, apiKey: 'test-key', workspaceId: 'workspace-1' },
                'billing',
                200,
            );

            expect(hints).toEqual([]);
            expect(requests).toEqual([{
                url: '/api/v1/projects/billing?include=hints',
                authorization: 'Bearer test-key',
                workspaceId: 'workspace-1',
            }]);
        } finally {
            hangingServer.closeAllConnections();
            await new Promise<void>((resolve, reject) => {
                hangingServer.close((error) => (error ? reject(error) : resolve()));
            });
        }
    });

    it('calls fetchScheduleHints after the paused block inside onDeployed', () => {
        const source = fs.readFileSync(
            path.resolve(__dirname, '../src/commands/deploy.ts'),
            'utf8',
        );
        const onDeployed = source.indexOf('onDeployed:');
        const paused = source.indexOf('if (options.paused)', onDeployed);
        const call = source.indexOf('await fetchScheduleHints(config, projectSlug)', onDeployed);
        const onFailed = source.indexOf('onFailed:', onDeployed);

        expect(onDeployed).toBeGreaterThanOrEqual(0);
        expect(paused).toBeGreaterThan(onDeployed);
        expect(call).toBeGreaterThan(paused);
        expect(onFailed).toBeGreaterThan(call);
    });
});
