import fs from 'fs';
import path from 'path';
import chalk from 'chalk';
import prompts from 'prompts';
import {
    Config,
    ConfigSource,
    credentialConflictMessage,
    normalizeHost,
    resolveConfig,
    userinfoHostMessage,
    writeConfigFile,
    removeConfigFile,
    findLocalConfigPath,
    getGlobalConfigPath,
} from '../utils/config';
import {
    decideWriteTarget,
    pathForTarget,
    ensureGitignoreCovers,
    confirmOverwrite,
    WriteTarget,
    WritePromptDependencies,
} from '../utils/config-write-target';
import {
    classifyWorkspaceInput,
    describeWorkspaceMatchFailure,
    fetchWorkspaces,
    selectWorkspaceInteractively,
    WorkspaceLookupRecord,
    WorkspaceScope,
} from '../utils/workspace-lookup';
import { displayHost, hostHasUserinfo } from '../utils/host-display';
import { keyLinkUrl } from '../utils/scoped-login';

export { selectWorkspaceInteractively } from '../utils/workspace-lookup';

export type { Config };

export const API_KEY_PROMPT = {
    type: 'password' as const,
    name: 'apiKey' as const,
    message: 'SolidActions API key',
};

interface LoginSecretOptions {
    stdin?: boolean;
    /** `--api-key [key]`: the key when a value followed it, `true` for the bare flag. */
    apiKeyFlag?: string | boolean;
    /** `--device`: hidden and ignored on its own; an error next to any key source. */
    device?: boolean;
    /** The scoped sign-in flags were given (`--areas`, `--allow-workspaces`, `--expires`); an error next to any key source. */
    scopedFlags?: boolean;
}

/** What `login` does: sign in with the browser, or with this key. */
export type LoginDecision = { kind: 'browser' } | { kind: 'key'; apiKey: string };

interface LoginSecretDependencies {
    input?: NodeJS.ReadableStream;
    isTTY?: boolean;
    prompt?: () => Promise<string | undefined>;
}

async function readAll(input: NodeJS.ReadableStream): Promise<string> {
    let value = '';
    for await (const chunk of input) {
        value += chunk.toString();
    }
    return value;
}

/**
 * Decide how `login` signs in. With no key source it is the browser sign-in.
 * A key comes from `--api-key KEY`, the masked prompt (bare `--api-key`),
 * `--stdin`, or the legacy positional argument, and only one of them may be
 * given. The key never has to be in argv.
 */
export async function resolveLoginApiKey(
    apiKey: string | undefined,
    options: LoginSecretOptions = {},
    dependencies: LoginSecretDependencies = {},
): Promise<LoginDecision> {
    const flagGiven = options.apiKeyFlag !== undefined && options.apiKeyFlag !== false;
    const flagValue = typeof options.apiKeyFlag === 'string' ? options.apiKeyFlag : undefined;
    const keySources = [apiKey !== undefined, flagValue !== undefined, options.stdin === true].filter(Boolean).length;
    const anyKeySource = keySources > 0 || flagGiven;

    if (options.device && anyKeySource) {
        throw new Error(
            'A key and the browser sign-in cannot be combined. '
            + 'Drop --device to sign in with the key, or drop the key to sign in with the browser.',
        );
    }
    if (options.scopedFlags && anyKeySource) {
        throw new Error(
            '--areas, --allow-workspaces and --expires belong to the browser sign-in and cannot be combined with a key. '
            + 'Drop them to sign in with the key, or drop the key to sign in with the browser. '
            + 'For a key with chosen areas, run `solidactions key link --areas ...`.',
        );
    }
    if (keySources > 1 || (apiKey !== undefined && flagGiven)) {
        throw new Error(
            'Pass the API key one way only: --api-key KEY, --stdin, or the legacy positional argument, not more than one.',
        );
    }
    if (!anyKeySource) {
        return { kind: 'browser' };
    }

    let resolved = apiKey ?? flagValue;

    if (options.stdin) {
        resolved = await readAll(dependencies.input ?? process.stdin);
    } else if (resolved === undefined) {
        const isTTY = dependencies.isTTY ?? process.stdin.isTTY === true;
        if (!isTTY) {
            throw new Error(
                'No terminal to ask for the API key. Pass it as --api-key KEY, pipe it with --stdin, '
                + 'or set SOLIDACTIONS_API_KEY without running login.',
            );
        }

        const prompt = dependencies.prompt ?? (async () => {
            const response = await prompts(API_KEY_PROMPT);
            return response.apiKey as string | undefined;
        });
        resolved = await prompt();

        if (resolved === undefined) {
            throw new Error('Login cancelled.');
        }
    }

    const trimmed = resolved.trim();
    if (!trimmed) {
        throw new Error('API key is required.');
    }

    return { kind: 'key', apiKey: trimmed };
}

export function clearConfig(): void {
    removeConfigFile(getGlobalConfigPath());
}


export class LoginHostConflictError extends Error {
    constructor(public flag: string, public envHost: string) {
        super(`${flag} disagrees with SOLIDACTIONS_HOST=${displayHost(envHost)}; refusing to send the API key.`);
    }
}

export class LoginHostInvalidError extends Error {
    constructor(public label: string, public raw: string) {
        super(`${label}=${JSON.stringify(raw)} is not a usable host; refusing to send the API key.`);
    }
}

export class LoginHostUserinfoError extends Error {
    constructor(public label: string, public host: string) {
        super(`${label} "${displayHost(host)}" contains a username/password; remove "user:pass@" — the CLI authenticates with your API key.`);
    }
}

export function resolveLoginHost(
    options: { dev?: boolean; host?: string },
    env: NodeJS.ProcessEnv = process.env,
): { host: string; isDefault: boolean } {
    const strip = (h: string) => h.trim().replace(/\/+$/, '');
    // Ruling 9: a non-empty value that strips to nothing is INVALID, never "absent".
    const usable = (raw: string, label: string): string => {
        const value = strip(raw);
        if (value === '') throw new LoginHostInvalidError(label, raw);
        return value;
    };
    const rawEnv = env.SOLIDACTIONS_HOST;
    const noUserinfo = (host: string, label: string): string => {
        if (hostHasUserinfo(host)) throw new LoginHostUserinfoError(label, host);
        return host;
    };
    const envHost = rawEnv !== undefined && rawEnv.trim() !== ''
        ? noUserinfo(usable(rawEnv, 'SOLIDACTIONS_HOST'), 'SOLIDACTIONS_HOST')
        : undefined;
    const explicitHostFlag = (raw: string) => {
        const host = noUserinfo(usable(raw, '--host'), '--host');
        return { host, flag: `--host ${displayHost(host)}` };
    };
    const explicit = options.host !== undefined
        ? explicitHostFlag(options.host)
        : options.dev
            ? { host: 'http://localhost:8000', flag: '--dev (http://localhost:8000)' }
            : undefined;
    if (explicit && envHost && normalizeHost(explicit.host) !== normalizeHost(envHost)) {
        throw new LoginHostConflictError(explicit.flag, envHost);
    }
    if (explicit) return { host: explicit.host, isDefault: false };
    if (envHost) return { host: envHost, isDefault: false };
    return { host: 'https://app.solidactions.com', isDefault: true };
}

/**
 * `resolveLoginHost` for the login commands: a refused host prints the
 * refusal to stderr and exits 1 before any request or config write.
 */
export function resolveLoginHostOrExit(options: { dev?: boolean; host?: string }): { host: string; isDefault: boolean } {
    try {
        return resolveLoginHost(options);
    } catch (error) {
        if (error instanceof LoginHostConflictError) {
            console.error(chalk.red(`error: ${error.message}`));
            console.error(chalk.red('Unset SOLIDACTIONS_HOST or pass the same host to --host.'));
            process.exit(1);
        }
        if (error instanceof LoginHostInvalidError) {
            console.error(chalk.red(`error: ${error.message}`));
            process.exit(1);
        }
        if (error instanceof LoginHostUserinfoError) {
            console.error(chalk.red(`error: ${error.message}`));
            process.exit(1);
        }
        throw error;
    }
}

/**
 * Path for a timestamped backup of `targetPath`, e.g.
 * `config.json.bak-2026-07-05T12-30-00Z`. Pure — takes `now` so tests are
 * deterministic.
 */
export function backupPathFor(targetPath: string, now: Date = new Date()): string {
    const timestamp = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
    return `${targetPath}.bak-${timestamp}`;
}

const LOGIN_REFUSAL_MESSAGE =
    'Refusing to write config non-interactively. Pass --global to update the machine-wide config ' +
    'at ~/.solidactions/config.json (a backup is kept if one exists), or --local to write ' +
    './.solidactions/config.json for just this directory.';

export const DEVICE_LOGIN_REFUSAL_MESSAGE =
    'No TTY detected. Re-run with the config destination made explicit: '
    + 'solidactions login --global --workspace <name> '
    + '(or use an API key: solidactions login --api-key <KEY> --global, or --stdin)';

export interface LoginWritePreflight {
    target: WriteTarget;
    targetPath: string;
    backupPath: string | null;
    backupCreated: boolean;
    credentialPersisted: boolean;
}

export interface LoginWritePreflightDependencies {
    isTTY?: boolean;
    destinationQuestion?: WritePromptDependencies['question'];
    overwriteQuestion?: WritePromptDependencies['question'];
}

function nearestExistingPath(startPath: string): string {
    let candidate = startPath;
    while (!fs.existsSync(candidate)) {
        const parent = path.dirname(candidate);
        if (parent === candidate) break;
        candidate = parent;
    }
    return candidate;
}

function failWritePreflight(targetPath: string, reason: string): never {
    console.error(chalk.red(
        `Cannot save configuration to ${targetPath}: ${reason}. `
        + 'Choose a writable destination with --local or --global and retry.',
    ));
    process.exit(1);
}

function assertDirectoryWritable(directoryPath: string, targetPath: string): void {
    let stat: fs.Stats;
    try {
        stat = fs.statSync(directoryPath);
    } catch (error: any) {
        failWritePreflight(targetPath, `could not inspect ${directoryPath} (${error.message})`);
    }
    if (!stat.isDirectory()) {
        failWritePreflight(targetPath, `${directoryPath} is not a directory`);
    }

    // accessSync is authoritative for the current identity. The mode check
    // also catches deliberately read-only fixtures when tests run as root.
    if ((stat.mode & 0o222) === 0 || (stat.mode & 0o111) === 0) {
        failWritePreflight(targetPath, `${directoryPath} is not writable/searchable`);
    }
    try {
        fs.accessSync(directoryPath, fs.constants.W_OK | fs.constants.X_OK);
    } catch {
        failWritePreflight(targetPath, `${directoryPath} is not writable/searchable`);
    }
}

/**
 * Resolve and validate the device-login destination before requesting a
 * browser approval. The returned path is reused after authorization.
 */
export async function preflightDeviceLoginWrite(
    options: { local?: boolean; global?: boolean },
    dependencies: LoginWritePreflightDependencies = {},
): Promise<LoginWritePreflight> {
    const target = await decideWriteTarget(options, undefined, DEVICE_LOGIN_REFUSAL_MESSAGE, {
        isTTY: dependencies.isTTY,
        question: dependencies.destinationQuestion,
    });
    const targetPath = pathForTarget(target);

    if (fs.existsSync(targetPath)) {
        let stat: fs.Stats;
        try {
            stat = fs.statSync(targetPath);
        } catch (error: any) {
            failWritePreflight(targetPath, error.message);
        }
        if (!stat.isFile()) {
            failWritePreflight(targetPath, 'the config path is not a regular file');
        }
        try {
            fs.accessSync(targetPath, fs.constants.R_OK);
        } catch {
            failWritePreflight(targetPath, 'the existing config is not readable for backup');
        }
    }

    const existingParent = nearestExistingPath(path.dirname(targetPath));
    assertDirectoryWritable(existingParent, targetPath);

    let backupPath: string | null = null;
    if (fs.existsSync(targetPath)) {
        backupPath = backupPathFor(targetPath);
        const proceed = await confirmOverwrite(targetPath, backupPath, {
            isTTY: dependencies.isTTY,
            question: dependencies.overwriteQuestion,
        });
        if (!proceed) {
            console.log(chalk.yellow('Aborted. No changes were made and no device code was requested.'));
            process.exit(0);
        }
    }

    return {
        target,
        targetPath,
        backupPath,
        backupCreated: false,
        credentialPersisted: false,
    };
}

/**
 * Persist the approved base credential before workspace discovery. Existing
 * device-login configs are backed up exactly once.
 */
export async function persistPreflightedLoginCredential(
    config: Config,
    preflight: LoginWritePreflight,
    options: { gitignore?: boolean },
): Promise<void> {
    if (preflight.backupPath && !preflight.backupCreated) {
        fs.copyFileSync(preflight.targetPath, preflight.backupPath);
        preflight.backupCreated = true;
        console.log(chalk.gray(`Backup saved to ${preflight.backupPath}`));
    }

    writeConfigFile(preflight.targetPath, config);
    preflight.credentialPersisted = true;

    if (preflight.target === 'local') {
        const targetRoot = path.dirname(path.dirname(preflight.targetPath));
        await ensureGitignoreCovers(targetRoot, !!options.gitignore);
    }
}

export function loginHostLines(resolved: { host: string; isDefault: boolean }): string[] {
    if (resolved.isDefault) {
        return [`Logging into ${displayHost(resolved.host)} (SolidActions Cloud)`];
    }
    return [`Host: ${displayHost(resolved.host)}`];
}

/**
 * Shared tail of API-key and device login: resolve the workspace against an
 * already-fetched list, persist the final config, and print success output.
 * Device login passes its already-written, preflighted destination.
 */
export async function completeLogin(
    config: Config,
    workspaces: WorkspaceLookupRecord[],
    options: { workspace?: string; local?: boolean; global?: boolean; gitignore?: boolean },
    scope: WorkspaceScope | null = null,
    preflight: LoginWritePreflight | null = null,
    dependencies: {
        selectWorkspace?: typeof selectWorkspaceInteractively;
        overwriteQuestion?: WritePromptDependencies['question'];
    } = {},
): Promise<void> {
    // Device-flow tokens carry a scope (mode + workspace_ids) that later
    // gates `workspace set`; absent for user-scoped Sanctum PATs.
    if (scope) {
        config.scopeMode = scope.mode;
        config.scopedWorkspaceIds = scope.workspace_ids;
    }

    // A --workspace the resolver refuses (not-found, ambiguous, or org-only)
    // never reaches writeConfigFile below on an API-key login, so it must exit
    // before the destination/confirm/backup block runs — otherwise the block
    // backs up and claims to overwrite a config that was never touched
    // (app#1197 finding 1). Device login (preflight set) keeps its own
    // --workspace-refusal handling below, which persists the credential first.
    if (!preflight && options.workspace) {
        const preflightMatch = classifyWorkspaceInput(options.workspace, workspaces);
        if (preflightMatch.kind !== 'match') {
            console.error(chalk.red(describeWorkspaceMatchFailure(preflightMatch)));
            process.exit(1);
            return;
        }
    }

    // Decide the destination and confirm any destructive overwrite BEFORE
    // workspace resolution (including the interactive picker), so the y/N
    // lands before the user has done the picker work, not after (app#1197).
    // Device login has already persisted its base credential via a preflight.
    let target: WriteTarget | undefined;
    let targetPath: string | undefined;
    let sameCredentialExisting: Partial<Config> | null = null;
    if (!preflight) {
        target = await decideWriteTarget({ local: options.local, global: options.global }, undefined, LOGIN_REFUSAL_MESSAGE);
        targetPath = pathForTarget(target);

        // The final config (which gains workspace/workspaceId) isn't known
        // until the workspace is chosen below, so we can't byte-compare
        // against it here. Compare credentials instead — the guard exists to
        // protect a *different* account's config from being clobbered.
        const existingRaw = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf-8') : null;
        let isDestructive = false;
        if (existingRaw !== null) {
            try {
                const existing = JSON.parse(existingRaw);
                isDestructive = existing.host !== config.host || existing.apiKey !== config.apiKey;
                if (!isDestructive) {
                    sameCredentialExisting = existing;
                }
            } catch {
                isDestructive = true;
            }
        }

        if (isDestructive) {
            const backupPath = backupPathFor(targetPath);
            const proceed = await confirmOverwrite(targetPath, backupPath, { question: dependencies.overwriteQuestion });
            if (!proceed) {
                console.log(chalk.yellow('Aborted. No changes were made.'));
                process.exit(0);
            }
            fs.copyFileSync(targetPath, backupPath);
            console.log(chalk.gray(`Backup saved to ${backupPath}`));
        }
    }

    // Resolve the workspace. Device login has already persisted its base
    // credential; API-key login still resolves before its first write.
    if (options.workspace) {
        const result = classifyWorkspaceInput(options.workspace, workspaces);
        if (result.kind !== 'match') {
            // Device login only. The pre-write guard above exits every
            // `!preflight` refusal, and the sole preflight caller
            // (`device-login`) runs `persistPreflightedLoginCredential` —
            // which sets `credentialPersisted` unconditionally — before
            // calling in, so the credential is always already on disk here.
            // Hence no `credentialPersisted` test and no non-preflight
            // fallback: that branch was unreachable and only duplicated the
            // guard's copy.
            writeConfigFile(preflight!.targetPath, config);
            console.error(chalk.yellow(describeWorkspaceMatchFailure(result)));
            console.error(chalk.yellow(
                `Authentication was saved to ${preflight!.targetPath}.`,
            ));
            console.error(chalk.yellow(
                'Run `solidactions workspace list`, then `solidactions workspace set <name>` to finish setup.',
            ));
            process.exit(1);
            return;
        }
        const match = result.workspace;
        config.workspace = match.slug ?? match.name;
        config.workspaceId = match.id;
    } else if (workspaces.length <= 1 || process.stdin.isTTY) {
        // 0 and 1 workspace need no interactive prompt, but their status copy
        // ("No workspaces found."/"Auto-selected workspace:") already lives in
        // selectWorkspaceInteractively (cli#137, on stderr) — route them
        // through it too so those strings have exactly one call site instead
        // of a stdout duplicate here (app#1482).
        const selectWorkspace = dependencies.selectWorkspace ?? selectWorkspaceInteractively;
        const selected = await selectWorkspace(workspaces);
        if (selected) {
            config.workspace = selected.slug ?? selected.name;
            config.workspaceId = selected.id;
        }
    } else {
        console.log(chalk.yellow(
            'Multiple workspaces are available, so no workspace was selected. '
            + 'Run `solidactions workspace list`, then `solidactions workspace set <name>`.',
        ));
    }

    // `writeConfigFile` writes the config wholesale, and the credentials-only
    // compare above cannot see a workspace pin going missing — so a
    // same-credential re-login that resolves no workspace of its own (picker
    // cancelled, or non-interactive with several workspaces) used to delete an
    // existing pin silently: no prompt and no .bak, because identical
    // credentials are not "destructive". The pin is still valid for this exact
    // account, so carry every workspace field forward instead. Deliberately
    // gated on unchanged credentials: when they differ, the pin belongs to a
    // different account and that path is already prompted and backed up.
    if (!config.workspaceId && sameCredentialExisting?.workspaceId) {
        config.workspace = sameCredentialExisting.workspace;
        config.workspaceId = sameCredentialExisting.workspaceId;
        config.workspaceOrg = sameCredentialExisting.workspaceOrg;
        console.log(chalk.gray(`Keeping the workspace already pinned in this config: ${config.workspace ?? config.workspaceId}`));
    }

    let savedTargetPath: string;
    if (preflight) {
        savedTargetPath = preflight.targetPath;
        writeConfigFile(preflight.targetPath, config);
    } else {
        savedTargetPath = targetPath!;
        writeConfigFile(targetPath!, config);

        if (target === 'local') {
            await ensureGitignoreCovers(process.cwd(), !!options.gitignore);
        }
    }

    if (config.workspaceId) {
        console.log(chalk.green('Logged in successfully!'));
        console.log(chalk.gray(`Configuration saved to ${savedTargetPath}`));
        console.log('');
        console.log(chalk.blue('Next step — scaffold a new project (includes AI tooling):'));
        console.log(chalk.gray('  solidactions init <project-name>      Creates ./<project-name>/ with scaffold + AI skills'));
        console.log(chalk.gray('  solidactions init                     Scaffolds in the current (empty) directory'));
        console.log('');
        console.log(chalk.blue('Quick start:'));
        console.log(chalk.gray('  solidactions project deploy <name>    Deploy current directory'));
        console.log(chalk.gray('  solidactions run start <proj> <wf>    Run a workflow'));
        console.log(chalk.gray('  solidactions run list                 List recent runs'));
    } else {
        console.log(chalk.yellow(`Authentication saved to ${savedTargetPath}.`));
        if (workspaces.length > 0) {
            console.log(chalk.yellow(
                'Run `solidactions workspace list`, then `solidactions workspace set <name>` to finish setup.',
            ));
        }
    }
}

export async function login(
    apiKey: string,
    options: { dev?: boolean; host?: string; workspace?: string; local?: boolean; global?: boolean; gitignore?: boolean },
) {
    const resolved = resolveLoginHostOrExit(options);
    const host = resolved.host;

    if (!apiKey || apiKey.trim().length === 0) {
        console.error(chalk.red('Error: API key is required.'));
        console.log(chalk.gray('Generate an API key at: ') + chalk.blue(keyLinkUrl(displayHost(host), {})));
        console.log(chalk.gray('Or sign in with the browser: `solidactions login` (add `--areas docs:edit` to ask for less).'));
        process.exit(1);
    }

    console.log(chalk.blue(`Initializing SolidActions CLI...`));
    for (const line of loginHostLines(resolved)) {
        console.log(resolved.isDefault ? chalk.yellow(line) : chalk.gray(line));
    }

    const config: Config = {
        host,
        apiKey: apiKey.trim(),
    };

    // 1. Validate the key BEFORE any disk write.
    let workspaces: WorkspaceLookupRecord[];
    let scope: WorkspaceScope | null;
    try {
        ({ workspaces, scope } = await fetchWorkspaces(config));
    } catch (e: any) {
        if (e.response?.status === 401) {
            console.error(chalk.red(`Invalid API key for ${displayHost(host)}.`));
        } else {
            console.error(chalk.red(`Could not reach ${displayHost(host)}: ${e.message}`));
        }
        process.exit(1);
        return;
    }

    await completeLogin(config, workspaces, options, scope);
}

export function logout(options: { local?: boolean; global?: boolean } = {}) {
    if (options.local && options.global) {
        console.error(chalk.red('Error: --local and --global are mutually exclusive.'));
        process.exit(1);
    }

    const globalPath = getGlobalConfigPath();
    const localPath = findLocalConfigPath(process.cwd());

    let targetPath: string | null;
    if (options.local) {
        targetPath = localPath;
        if (!targetPath) {
            console.error(chalk.red(`No local config found in ${process.cwd()} or any parent directory.`));
            process.exit(1);
        }
    } else if (options.global) {
        targetPath = globalPath;
    } else {
        targetPath = localPath ?? globalPath;
    }

    const removed = removeConfigFile(targetPath);
    if (removed) {
        console.log(chalk.green(`Logged out. Removed ${targetPath}`));
    } else {
        console.log(chalk.gray(`Not logged in (no config at ${targetPath}) — nothing to remove.`));
        process.exit(0);
    }
}

export function whoami() {
    const resolved = resolveConfig();
    if (resolved?.credentialConflict) {
        // stderr, like requireResolvedConfig (PM ruling 7).
        console.error(chalk.red(credentialConflictMessage(resolved.credentialConflict)));
        process.exit(1);
    }
    if (resolved && hostHasUserinfo(resolved.config.host)) {
        console.error(chalk.red(userinfoHostMessage(resolved.config.host, resolved.sources.host)));
        process.exit(1);
    }
    if (!resolved || !resolved.config.apiKey) {
        console.log(chalk.yellow('Not initialized.'));
        console.log(chalk.gray('Run "solidactions login --global" to configure.'));
        process.exit(1);
    }

    const { config, sources } = resolved;
    const maskedKey = config.apiKey.length > 12
        ? `${config.apiKey.substring(0, 8)}...${config.apiKey.slice(-4)}`
        : config.apiKey;

    const fmt = (src: ConfigSource): string => {
        if (src === 'env') return chalk.gray('(from $SOLIDACTIONS_* env var)');
        if (src === 'cli') return chalk.gray('(from -w flag)');
        if (src === 'default') return chalk.gray('(default)');
        if (src === null) return chalk.gray('(unset)');
        return chalk.gray(`(from ${src})`);
    };

    const workspaceName = config.workspace ?? config.workspaceId;
    const workspaceLabel = !config.workspaceId && !config.workspace
        ? ''
        : !config.workspace
            ? `${config.workspaceId} (slug unknown — run 'workspace set <slug>' to populate)`
            : config.workspaceOrg
                ? `${workspaceName} — organization ${config.workspaceOrg}${config.workspaceId ? ` (${config.workspaceId})` : ''}`
                : `${workspaceName}${config.workspaceId ? ` (${config.workspaceId})` : ''}`;

    console.log(chalk.blue('Current configuration:'));
    console.log(`  Host:        ${displayHost(config.host).padEnd(50)} ${fmt(sources.host)}`);
    console.log(`  API Key:     ${maskedKey.padEnd(50)} ${fmt(sources.apiKey)}`);
    console.log(`  Workspace:   ${workspaceLabel.padEnd(50)} ${fmt(sources.workspaceId)}`);
}
