import axios from 'axios';
import chalk from 'chalk';
import '../utils/api';
import { Config } from '../utils/config';
import { displayHost } from '../utils/host-display';
import { fetchWorkspaces, WorkspaceLookupRecord, WorkspaceScope } from '../utils/workspace-lookup';
import {
    completeLogin,
    persistPreflightedLoginCredential,
    preflightDeviceLoginWrite,
    resolveLoginHostOrExit,
} from './login';
import { ScopedLoginError, ScopedLoginRequest, deviceCodeHints, describeScopedLogin, narrowedScope } from '../utils/scoped-login';

// Public device-flow client id — not a secret; matches the server-seeded
// oauth_clients row (config('services.cli.oauth_client_id') on the app side).
const CLI_OAUTH_CLIENT_ID = '9f1b6e2a-9c1e-4b6e-8f0a-6c9f2b1e7d4c';

// CLI capability scopes requested at device-code issuance — the server
// rejects any scope not pre-registered via Passport::tokensCan().
//
// `env:reveal` is REQUESTED here but not necessarily GRANTED: the consent
// screen renders it as a default-off checkbox, and the server strips it from
// the issued token unless the user ticks it. Requesting it is what makes the
// opt-in reachable at all — a scope absent from this string can never be
// added at consent time, because the device code's scope set is frozen when
// the code is created (#1252).
const CLI_SCOPES_WITH_REVEAL = 'env env:reveal deploy runs docs databases';

// `connections:request` (cli#219, connect links) is granted with the token
// like the other CLI scopes. It comes first; a server that has not
// registered it rejects the whole request with `invalid_scope`, and the
// next list is tried.
const CLI_SCOPES_WITH_CONNECT_LINKS = 'env env:reveal deploy runs docs databases connections:request';

// Pre-#1252 scope list, kept as the fallback for servers that haven't
// registered `env:reveal` yet (older production, a lagging staging, a
// self-hosted install). Passport rejects the entire device-code request with
// `invalid_scope` if ANY requested scope is unregistered, so requesting
// `env:reveal` unconditionally would hard-break device login everywhere
// until every server picks up the companion change.
const CLI_SCOPES_LEGACY = 'env deploy runs docs databases';

// The per-area list (#2911 part 3), tried first: each area is asked for at Read
// (`:read`) and at Read and edit (`:edit`) so the consent screen can narrow it
// line by line. `workspace:read` is what the API group gate and this command's
// own workspace lookup need whenever any other scope is kept. A server that has
// not registered one of these names rejects the whole request with
// `invalid_scope`, and the next list is tried.
const CLI_SCOPES_FINE = 'deploy:read deploy:edit runs:read runs:edit env:read env:edit crews:read crews:edit '
    + 'docs:read docs:edit databases:read databases:edit connections:request env:reveal workspace:read';

// Tried in order; each retry only on 400 `invalid_scope`.
const CLI_SCOPE_LISTS = [CLI_SCOPES_FINE, CLI_SCOPES_WITH_CONNECT_LINKS, CLI_SCOPES_WITH_REVEAL, CLI_SCOPES_LEGACY];

interface DeviceCodeResponse {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    expires_in: number;
    interval: number;
}

export interface TokenResponse {
    access_token: string;
    expires_in: number;
}

/**
 * Request a device code with the per-area scope list first. If the server
 * doesn't yet recognize a scope it rejects the whole request with 400
 * `invalid_scope` — retry with the next, older list (the coarse list with
 * `connections:request`, then without it, then the legacy list without
 * `env:reveal`) so login still succeeds: at most 4 requests (1 when areas
 * were asked for). Any other rejection (e.g. a bad client_id) still fails
 * loudly; only this specific, detectable condition is swallowed.
 *
 * With a scoped request the narrowed scope list replaces the coarse lists
 * and the settings text and session length ride along as device-code hints.
 * A server that cannot narrow answers `invalid_scope` to the one narrowed
 * list, and the sign-in stops instead of falling back to a wider list.
 */
export async function requestDeviceCode(host: string, request?: ScopedLoginRequest): Promise<DeviceCodeResponse> {
    const narrowed = request !== undefined && request.areas.length > 0;
    const lists = narrowed && request !== undefined ? [narrowedScope(request.areas)] : CLI_SCOPE_LISTS;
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

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll POST /oauth/token per RFC 8628 §3.5: repeat at `intervalSeconds`,
 * honoring `authorization_pending` (keep polling) and `slow_down` (add
 * `slowDownIncrementSeconds` to the interval and keep polling). Rejects on
 * any other OAuth error, including a server-sent `expired_token`.
 * `slowDownIncrementSeconds` defaults to the RFC-recommended 5s and is only
 * overridden by tests, to keep them fast.
 *
 * `expiresInSeconds` bounds the loop client-side to the device code's own
 * lifetime, so a server that never emits `expired_token` (and just keeps
 * returning `authorization_pending`) can't cause an infinite poll.
 */
export async function pollForToken(
    host: string,
    clientId: string,
    deviceCode: string,
    intervalSeconds: number,
    expiresInSeconds: number,
    slowDownIncrementSeconds = 5,
): Promise<TokenResponse> {
    let interval = intervalSeconds;
    let elapsed = 0;

    while (true) {
        if (elapsed + interval > expiresInSeconds) {
            throw new Error('device code expired — run `solidactions login` again');
        }
        await sleep(interval * 1000);
        elapsed += interval;

        try {
            const response = await axios.post(`${host}/oauth/token`, {
                grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
                device_code: deviceCode,
                client_id: clientId,
            });
            return response.data;
        } catch (error: any) {
            const oauthError = error?.response?.data?.error;
            if (oauthError === 'authorization_pending') {
                continue;
            }
            if (oauthError === 'slow_down') {
                interval += slowDownIncrementSeconds;
                continue;
            }
            if (oauthError === 'expired_token') {
                throw new Error('device code expired — run `solidactions login` again');
            }
            throw new Error(oauthError || error.message);
        }
    }
}

export async function deviceLogin(
    options: { dev?: boolean; host?: string; workspace?: string; local?: boolean; global?: boolean; gitignore?: boolean },
    scoped?: ScopedLoginRequest,
): Promise<void> {
    const resolved = resolveLoginHostOrExit(options);
    const host = resolved.host;
    const preflight = await preflightDeviceLoginWrite(options);

    console.log(chalk.blue('Requesting device authorization...'));
    let code: DeviceCodeResponse;
    try {
        code = await requestDeviceCode(host, scoped);
    } catch (error: any) {
        if (error instanceof ScopedLoginError) {
            console.error(chalk.red(`error: ${error.message}`));
            process.exit(1);
            return;
        }
        throw error;
    }
    if (scoped) {
        for (const line of describeScopedLogin(scoped)) {
            console.log(chalk.gray(line));
        }
    }

    // Deliberately the bare verification_uri, never verification_uri_complete:
    // the server ignores prefilled codes (phishing defense) — the user types
    // the code shown here.
    console.log('');
    console.log(chalk.green('To finish signing in, visit:'));
    console.log('  ' + chalk.blue.underline(code.verification_uri));
    console.log(chalk.gray('  and enter code: ') + chalk.bold(code.user_code));
    console.log('');
    console.log(chalk.gray('Waiting for approval in your browser...'));

    let token: TokenResponse;
    try {
        token = await pollForToken(host, CLI_OAUTH_CLIENT_ID, code.device_code, code.interval || 5, code.expires_in);
    } catch (error: any) {
        console.error(chalk.red('Device login failed:'), error.message);
        process.exit(1);
        return;
    }

    const config: Config = { host, apiKey: token.access_token, signIn: 'browser' };
    await persistPreflightedLoginCredential(config, preflight, options);

    let workspaces: WorkspaceLookupRecord[];
    let scope: WorkspaceScope | null;
    try {
        ({ workspaces, scope } = await fetchWorkspaces(config));
    } catch (e: any) {
        if (e.response?.status === 401) {
            console.error(chalk.red(`Authentication was saved to ${preflight.targetPath}, but ${displayHost(host)} rejected it during workspace discovery.`));
        } else {
            console.error(chalk.red(
                `Authentication was saved to ${preflight.targetPath}, but workspace discovery failed: ${e.message}`,
            ));
        }
        console.error(chalk.yellow('Run `solidactions workspace set <name>` when workspace access is available.'));
        process.exit(1);
        return;
    }

    await completeLogin(config, workspaces, options, scope, preflight);
}
