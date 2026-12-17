/**
 * requestDeviceCode with a scoped sign-in request (cli#299, Task 2): the
 * narrowed scope list replaces the coarse lists, the parsed settings text
 * and session length ride along as device-code hints, and a server that
 * cannot narrow answers `invalid_scope` exactly once.
 *
 * Test-double policy (decision 0007): real in-process HTTP server over a
 * real socket — the `startServer` shape copied from
 * tests/device-login-scope-fallback.test.ts — answering `POST
 * /oauth/device/code` only, with answers copied from the app contract. No
 * mocks, stubs or fakes: the real `requestDeviceCode` sends real HTTP.
 */
import http from 'http';
import { AddressInfo } from 'net';
import { afterEach, describe, expect, it } from 'vitest';
import { requestDeviceCode } from '../src/commands/device-login';
import { buildScopedLoginRequest, ScopedLoginError } from '../src/utils/scoped-login';

function startServer(
    handler: (body: Record<string, unknown>, requestIndex: number) => { status: number; body: unknown },
): Promise<{ server: http.Server; host: string; requests: Record<string, unknown>[] }> {
    const requests: Record<string, unknown>[] = [];
    const server = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (chunk) => { raw += chunk; });
        req.on('end', () => {
            const body = JSON.parse(raw || '{}');
            requests.push(body);
            const { status, body: responseBody } = handler(body, requests.length - 1);
            res.writeHead(status, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(responseBody));
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const port = (server.address() as AddressInfo).port;
            resolve({ server, host: `http://127.0.0.1:${port}`, requests });
        });
    });
}

describe('requestDeviceCode — scoped sign-in request', () => {
    let server: http.Server | undefined;

    afterEach(() => {
        return new Promise<void>((resolve, reject) => {
            if (!server) return resolve();
            server.close((err) => (err ? reject(err) : resolve()));
        });
    });

    function acceptedCode() {
        return {
            status: 200,
            body: {
                device_code: 'device-code',
                user_code: 'USER-CODE',
                verification_uri: 'https://example.test/device',
                expires_in: 600,
                interval: 5,
            },
        };
    }

    function invalidScope() {
        return {
            status: 400,
            body: {
                error: 'invalid_scope',
                error_description: 'The requested scope is invalid, unknown, or malformed',
            },
        };
    }

    const FINE = 'deploy:read deploy:edit runs:read runs:edit env:read env:edit crews:read crews:edit '
        + 'docs:read docs:edit databases:read databases:edit connections:request env:reveal workspace:read';
    const WITH_CONNECT_LINKS = 'env env:reveal deploy runs docs databases connections:request';
    const WITH_REVEAL = 'env env:reveal deploy runs docs databases';

    // The OAuth client id is public (it identifies the CLI to the server; it
    // is not a secret — see the comment on CLI_OAUTH_CLIENT_ID in
    // src/commands/device-login.ts). Pinned here so the whole-body toEqual
    // below stays exact.
    const CLI_CLIENT_ID = '9f1b6e2a-9c1e-4b6e-8f0a-6c9f2b1e7d4c';

    it('sends the fine list with no hints when no request was given (plain login is unchanged)', async () => {
        const started = await startServer(() => acceptedCode());
        server = started.server;

        const result = await requestDeviceCode(started.host);

        expect(result.device_code).toBe('device-code');
        expect(started.requests).toHaveLength(1);
        expect(started.requests[0]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: FINE,
        });
    });

    it('sends exactly client_id, scope, settings and session_seconds for areas, workspaces and expiry', async () => {
        const started = await startServer(() => acceptedCode());
        server = started.server;
        const scoped = buildScopedLoginRequest({ areas: 'docs:edit,env', allowWorkspaces: 'acme', expires: '1d' })!;

        const result = await requestDeviceCode(started.host, scoped);

        expect(result.device_code).toBe('device-code');
        expect(started.requests).toHaveLength(1);
        expect(started.requests[0]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: 'env:read docs:read docs:edit workspace:read',
            settings: 'env-r~docs-e~w-acme',
            session_seconds: 86400,
        });
    });

    it('keeps the fine scope and sends only the workspace hint for a workspace-only request', async () => {
        const started = await startServer(() => acceptedCode());
        server = started.server;
        const scoped = buildScopedLoginRequest({ allowWorkspaces: 'acme' })!;

        const result = await requestDeviceCode(started.host, scoped);

        expect(result.device_code).toBe('device-code');
        expect(started.requests).toHaveLength(1);
        expect(started.requests[0]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: FINE,
            settings: 'w-acme',
        });
    });

    it('sends the workspace hint with every list tried when the first two are refused', async () => {
        const started = await startServer((body) => {
            return body.scope === FINE || body.scope === WITH_CONNECT_LINKS ? invalidScope() : acceptedCode();
        });
        server = started.server;
        const scoped = buildScopedLoginRequest({ allowWorkspaces: 'acme' })!;

        const result = await requestDeviceCode(started.host, scoped);

        expect(result.device_code).toBe('device-code');
        expect(started.requests).toHaveLength(3);
        expect(started.requests[0]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: FINE,
            settings: 'w-acme',
        });
        expect(started.requests[1]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: WITH_CONNECT_LINKS,
            settings: 'w-acme',
        });
        expect(started.requests[2]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: WITH_REVEAL,
            settings: 'w-acme',
        });
    });

    it('refuses with the cannot-narrow line after exactly one request when areas were asked and the server cannot narrow', async () => {
        const started = await startServer(() => invalidScope());
        server = started.server;
        const scoped = buildScopedLoginRequest({ areas: 'docs' })!;

        const error = await requestDeviceCode(started.host, scoped).catch((e) => e);

        expect(error).toBeInstanceOf(ScopedLoginError);
        expect(error.message).toMatch(/cannot narrow a sign-in/);
        expect(started.requests).toHaveLength(1);
    });

    it('rethrows the original error when the server refuses for another reason, after sending the narrowed request', async () => {
        const started = await startServer(() => ({
            status: 400,
            body: {
                error: 'invalid_client',
                error_description: 'Client authentication failed',
            },
        }));
        server = started.server;
        const scoped = buildScopedLoginRequest({ areas: 'docs' })!;

        const error = await requestDeviceCode(started.host, scoped).catch((e) => e);

        expect(error).not.toBeInstanceOf(ScopedLoginError);
        expect(error?.response?.status).toBe(400);
        expect(started.requests).toHaveLength(1);
        expect(started.requests[0]).toEqual({
            client_id: CLI_CLIENT_ID,
            scope: 'docs:read workspace:read',
            settings: 'docs-r',
        });
    });
});
