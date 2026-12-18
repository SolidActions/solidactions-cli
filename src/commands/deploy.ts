import fs from 'fs';
import path from 'path';
import { createHash, randomUUID } from 'crypto';
import axios from 'axios';
import chalk from 'chalk';
import yaml from 'js-yaml';
import prompts from 'prompts';
import { SolidActionsConfig, parseYamlEnvVars } from '../utils/env';
import { validateItems } from '../utils/validate-items';
import { appFilesFolder, appFilesProblem, publishAppFiles } from '../utils/app-files';
import { buildAppSyncPayload, emptyColourWarnings, formatAppSync, syncApp } from '../utils/app-sync';
import { buildPagesSyncPayload, bundleCodePages, formatPagesSummary, formatPagesSyncFailure, listCodePages, pagesSyncOutcome, readPageBodies, syncPages, terminalExitCode } from '../utils/pages-sync';
import { buildFunctionsSyncPayload, formatFunctionsSummary, formatFunctionsSyncFailure, functionsSyncOutcome, joinSyncOutcomes, listCodeFunctions, readFunctionSources, syncFunctions } from '../utils/functions-sync';
import { authFailedLine, formatApiFailure, getApiHeaders, requireConfigWithWorkspace } from '../utils/api';
import { driftWarningLines, sourceOfTruthRefusal, withOverrideSourceOfTruth } from '../utils/source-of-truth';
import type { Config } from '../utils/config';
import type { PageBundle } from '../utils/page-bundle';
import { displayHost } from '../utils/host-display';
import { planDeployFiles } from '../utils/deploy-ignore';
import { baseWireValue, readSandboxBase, writeSandboxBase } from '../utils/sandbox-base';
import { buildProjectSlug, slugifyName } from '../utils/slug';
import { getProjectBySlugOrCanonical } from '../utils/project-ref';
import { hasSolidActionsSkills } from '../utils/skills';
import { createTarArchive } from '../utils/tar-archive';
import { startDeployStatusPoll } from '../utils/deploy-status-poll';
import {
    formatScheduleHints,
    parseScheduleHints,
    type TightScheduleHint,
} from '../utils/schedule-hints';
import {
    buildDeployForm,
    collectSourceMetadata,
    createDeployArchiveLocation,
    formatRevisionSummary,
    parseDeployAcceptance,
    sanitizeDisplayText,
    shouldCollectGitMetadata,
    type SourceMetadata,
} from '../utils/source-provenance';
import {
    formatDeploymentRevision,
    type ProjectDeploymentDetail,
} from './project-view';

export let archiveMd5: string | null = null;

/** Printed when a deploy target has no SolidActions skill files installed. */
export const SKILLS_TIP_LINES = [
    'Tip: no SolidActions skill files found (.claude/skills/solidactions-*). Your AI assistant',
    'works much better with them — run `solidactions ai init --claude` (or --agents) in this',
    'directory to add them.',
];

/**
 * Validate project structure before deployment.
 * Checks for required files and SDK dependency.
 */
export function validateProject(sourceDir: string): { valid: boolean; errors: string[]; warnings: string[] } {
    const errors: string[] = [];
    const warnings: string[] = [];

    // Check for solidactions.yaml
    const solidactionsPath = path.join(sourceDir, 'solidactions.yaml');
    if (!fs.existsSync(solidactionsPath)) {
        errors.push('solidactions.yaml not found. This file defines your workflows.');
        return { valid: false, errors, warnings };
    }

    // Parse solidactions.yaml
    let config: SolidActionsConfig;
    try {
        const configContent = fs.readFileSync(solidactionsPath, 'utf8');
        config = yaml.load(configContent) as SolidActionsConfig;
    } catch (err: any) {
        errors.push(`Failed to parse solidactions.yaml: ${err.message}`);
        return { valid: false, errors, warnings };
    }

    const raw = (config ?? {}) as { workflows?: unknown; pages?: unknown; functions?: unknown };
    // Presence selects the retained workflow checks: an explicit `workflows: []`
    // still requires package.json and the SDK.
    const hasWorkflows = Array.isArray(raw.workflows);
    const hasPages = Array.isArray(raw.pages) && raw.pages.length > 0;
    const hasFunctions = Array.isArray(raw.functions) && raw.functions.length > 0;
    const hasAppFiles = appFilesFolder(config) !== undefined;
    const filesProblem = appFilesProblem(config?.app);
    if (filesProblem !== null) errors.push(filesProblem);

    if (config?.workflows !== undefined && !Array.isArray(config.workflows)) {
        errors.push('Invalid solidactions.yaml: workflows section is required.');
    } else if (!hasWorkflows && !hasPages && !hasFunctions && !hasAppFiles) {
        errors.push('solidactions.yaml must declare at least one of workflows, pages, functions.');
        return { valid: false, errors, warnings };
    }

    if (hasWorkflows) {
        // Check for package.json
        const packageJsonPath = path.join(sourceDir, 'package.json');
        if (!fs.existsSync(packageJsonPath)) {
            errors.push('package.json not found. Initialize with: npm init');
            return { valid: false, errors, warnings };
        }

        // Read and validate package.json
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        const allDeps = { ...packageJson.dependencies, ...packageJson.devDependencies };

        // Check for SDK - either @solidactions/sdk or bundled sdk folder
        const hasSdkPackage = '@solidactions/sdk' in allDeps;
        const hasBundledSdk = fs.existsSync(path.join(sourceDir, 'sdk'));

        if (!hasSdkPackage && !hasBundledSdk) {
            errors.push('Missing SDK in package.json dependencies. Run: npm install @solidactions/sdk');
        }

        // Check for TypeScript config if .ts files are used
        const srcDir = path.join(sourceDir, 'src');
        const hasTypeScriptFiles = fs.existsSync(srcDir) &&
            fs.readdirSync(srcDir).some(f => f.endsWith('.ts') || f.endsWith('.tsx'));

        if (hasTypeScriptFiles) {
            const tsconfigPath = path.join(sourceDir, 'tsconfig.json');
            if (!fs.existsSync(tsconfigPath)) {
                warnings.push('TypeScript files detected but tsconfig.json not found. Build may fail.');
            }
        }

        // Validate each workflow
        for (const wf of config.workflows ?? []) {
            if (typeof wf !== 'object' || wf === null) {
                errors.push(`Workflow entry must be an object with a 'name' field.`);
                continue;
            }
            if (!wf.name) {
                errors.push(`Workflow missing required 'name' field.`);
                continue;
            }

            // Must have either command: or file:
            if (!wf.command && !wf.file) {
                errors.push(`Workflow "${wf.name}": must specify either 'command:' or 'file:'.`);
                continue;
            }

            // If file: is specified, verify the file exists
            if (wf.file) {
                const filePath = path.join(sourceDir, wf.file);
                if (!fs.existsSync(filePath)) {
                    errors.push(`Workflow "${wf.name}": file "${wf.file}" not found.`);
                }
            }
        }
    }

    for (const itemError of validateItems(config, sourceDir)) {
        errors.push(`${itemError.entry}.${itemError.field}: ${itemError.message}`);
    }

    return { valid: errors.length === 0, errors, warnings };
}


/**
 * When `noCache` is true, returns an archive entry with a unique name and
 * random content that busts the build-layer content hash (Blaxel/Daytona S3
 * MD5 and BuildKit COPY . layer). Returns null when noCache is false/undefined.
 */
export function cacheBusterEntry(noCache: boolean): { name: string; content: string } | null {
    if (!noCache) {
        return null;
    }
    const uuid = randomUUID();
    return {
        name: `tenantcode/sa-nocache-${uuid}`,
        content: `force-rebuild ${uuid} ${Date.now()}`,
    };
}

interface DeployOptions {
    env?: string;
    create?: boolean;
    configOnly?: boolean;
    noCache?: boolean;
    gitMetadata?: boolean;
    paused?: boolean;
    overrideSourceOfTruth?: boolean;
    appName?: string;
}

export function projectStatusUrl(host: string, projectSlug: string): string {
    return `${host}/api/v1/projects/${encodeURIComponent(projectSlug)}`;
}

export async function fetchDeploymentConfirmation(
    config: Config,
    projectSlug: string,
): Promise<ProjectDeploymentDetail> {
    const response = await axios.get(
        `${projectStatusUrl(config.host, projectSlug)}?include=deployment`,
        { headers: getApiHeaders(config) },
    );
    return response.data;
}

export function scheduleHintsUrl(host: string, projectSlug: string): string {
    return projectStatusUrl(host, projectSlug) + '?include=hints';
}

export async function fetchScheduleHints(
    config: Config,
    projectSlug: string,
    timeoutMs = 5000,
): Promise<TightScheduleHint[]> {
    try {
        const response = await axios.get(
            scheduleHintsUrl(config.host, projectSlug),
            { headers: getApiHeaders(config), timeout: timeoutMs },
        );
        return parseScheduleHints(response.data);
    } catch {
        return [];
    }
}

/**
 * True when the fetched project's recorded latest successful deployment is
 * the one this deploy produced. A null `acceptedDeploymentId` (legacy server
 * response) has nothing to confirm against, so it counts as a match.
 */
export function isConfirmationMatch(
    project: ProjectDeploymentDetail,
    acceptedDeploymentId: string | null,
): boolean {
    if (!acceptedDeploymentId) {
        return true;
    }
    const deployment = project.latest_successful_deployment ?? null;
    return project.deployment_matches_deployed_hash === true
        && deployment !== null
        && deployment.id === acceptedDeploymentId;
}

/**
 * Rebuild provenance can lag server-side (app #972): the instant status
 * flips to "deployed", the confirmation record may not have caught up yet,
 * so a healthy deploy can transiently look like a mismatch. Retries a short,
 * bounded number of times before accepting whatever the last fetch reported.
 * Exit code is unaffected either way — this only changes which message prints.
 */
export async function confirmDeploymentWithRetry(
    acceptedDeploymentId: string | null,
    fetcher: () => Promise<ProjectDeploymentDetail>,
    options: { attempts?: number; delayMs?: number; wait?: (ms: number) => Promise<void> } = {},
): Promise<ProjectDeploymentDetail> {
    const attempts = options.attempts ?? 3;
    const delayMs = options.delayMs ?? 500;
    const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

    let result: ProjectDeploymentDetail;
    for (let attempt = 1; attempt <= attempts; attempt++) {
        result = await fetcher();
        if (isConfirmationMatch(result, acceptedDeploymentId) || attempt === attempts) {
            return result;
        }
        await wait(delayMs);
    }
    // Unreachable: the loop always returns on its final iteration.
    return result!;
}

export function formatDeploymentConfirmation(
    project: ProjectDeploymentDetail,
    acceptedDeploymentId: string | null,
    sourceMetadataRejected: string | null,
): string[] {
    if (!acceptedDeploymentId) {
        return ['Build finished; revision confirmation unavailable (legacy server response).'];
    }

    const deployment = project.latest_successful_deployment ?? null;

    if (!deployment) {
        return ['Build finished, but the server has no successful deployment recorded yet for this project.'];
    }

    if (project.deployment_matches_deployed_hash !== true) {
        return ["Build finished, but the running revision hash does not match the server's recorded successful deployment."];
    }

    if (deployment.id !== acceptedDeploymentId) {
        return ['Build finished, but this deployment was not recorded as the latest successful deployment.'];
    }

    const revisionLines = formatDeploymentRevision(deployment);
    const noRevisionReported = revisionLines[0] === 'No source revision was reported.';
    const lines = [
        noRevisionReported
            ? 'Deployment confirmed, but no source revision was reported for it.'
            : 'Deployment revision confirmed.',
    ];
    if (sourceMetadataRejected) {
        const safeReason = sanitizeDisplayText(sourceMetadataRejected, 100) ?? 'invalid_metadata';
        lines.push(`Optional source metadata was rejected by the server (${safeReason}).`);
    }
    lines.push(...(noRevisionReported ? revisionLines.slice(1) : revisionLines));
    return lines;
}

/**
 * Provenance collection is optional, best effort — a failure here must never
 * fail the deploy. Wraps collectSourceMetadata() (or an injected collector,
 * for testing) in a try/catch and degrades to null on throw.
 */
export function safeCollectSourceMetadata(
    sourceDir: string,
    options: { gitMetadata?: boolean },
    collector: (sourceDir: string) => SourceMetadata | null = collectSourceMetadata,
): SourceMetadata | null {
    if (!shouldCollectGitMetadata(options)) {
        return null;
    }

    try {
        return collector(sourceDir);
    } catch {
        return null;
    }
}

/**
 * Raw warning shape returned by the server's sync-yaml endpoint
 * (`ProjectApiController::syncYamlDeclarations`) when a YAML declaration
 * names a resource that does not (yet) exist in the workspace. Non-fatal —
 * the declaration is still saved so it resolves once the resource exists.
 */
interface SyncYamlWarning {
    env_name?: string;
    reason?: string;
    key?: string;
    name?: string;
    message?: string;
    [key: string]: unknown;
}

/**
 * Turns the raw `warnings` array from the sync-yaml response into
 * human-readable lines. Pure, defensive: any non-array input (undefined,
 * null, an object, a string) yields `[]`, and an unrecognized/future
 * `reason` still produces a readable line instead of crashing or printing
 * "undefined" (app#1150).
 */
export function formatSyncYamlWarnings(warnings: unknown): string[] {
    if (!Array.isArray(warnings)) {
        return [];
    }

    return warnings.map((warning: SyncYamlWarning) => {
        const envName = warning?.env_name ?? 'unknown';
        // The server always sends `key`/`name` alongside its reason; if one is
        // ever missing, fall through to the generic line rather than naming the
        // unresolved resource "undefined".
        const target = warning?.key ?? warning?.name;

        if (typeof target === 'string' && target !== '') {
            switch (warning?.reason) {
                case 'global_variable_not_found_in_workspace':
                    return `${envName} → no workspace variable with key "${target}"`;
                case 'oauth_connection_not_found_in_workspace':
                    return `${envName} → no OAuth connection named "${target}"`;
                case 'workspace_database_not_found_in_workspace':
                    return `${envName} → no workspace database named "${target}"`;
            }
        }

        // Docs warnings carry their own full sentence; print it as is.
        if (
            (warning?.reason === 'docs_path_not_found' || warning?.reason === 'docs_not_granted')
            && typeof warning.message === 'string'
            && warning.message !== ''
        ) {
            return warning.message;
        }

        return `${envName} → unresolved (${warning?.reason ?? 'unknown reason'})`;
    });
}

/**
 * Push YAML env declarations to the project.
 * This registers all YAML-declared vars and their mappings.
 *
 * Always POSTs, even when `parsedVars` is empty: the endpoint prunes stale
 * mappings on an explicit `declarations: []`, so removing the last YAML env
 * declaration must still reach it (spec #1127 §4B).
 *
 * Throws the raw axios error on failure — callers decide how to handle it
 * (PM round #1127 finding 14: a failed sync must never be reported as
 * success by the caller).
 */
export async function pushYamlDeclarations(
    config: { host: string; apiKey: string; workspaceId?: string },
    projectSlug: string,
    yamlConfig: SolidActionsConfig,
    baseSourceHash?: string,
    overrideSourceOfTruth?: boolean,
): Promise<void> {
    const parsedVars = parseYamlEnvVars(yamlConfig);

    // Build the declarations array
    const declarations = parsedVars.map(v => ({
        env_name: v.key,
        yaml_default_global_key: v.mappedTo,
        yaml_default_oauth_name: v.oauthName,
        yaml_default_database_name: v.databaseName,
        yaml_default_docs_path: v.docsPath,
        source: 'yaml' as const,
    }));

    const response = await axios.post(
        `${config.host}/api/v1/projects/${projectSlug}/variable-mappings/sync-yaml`,
        withOverrideSourceOfTruth({ declarations, ...(baseSourceHash !== undefined ? { base_source_hash: baseSourceHash } : {}) }, overrideSourceOfTruth),
        {
            headers: getApiHeaders(config, 'application/json'),
        }
    );

    // Non-fatal: a warning means a declared resource doesn't exist in the
    // workspace yet, not that the sync failed (app#1150).
    const body = response?.data;
    const rawWarnings = (body !== null && typeof body === 'object') ? body.warnings : undefined;
    const warnings = formatSyncYamlWarnings(rawWarnings);
    const unresolvedSuffix = warnings.length > 0 ? ` (${warnings.length} unresolved)` : '';
    console.log(chalk.gray(`Synced ${declarations.length} YAML env declarations${unresolvedSuffix}`));

    // A `warnings` key that isn't an array means the response shape changed
    // under us. Say so rather than silently reporting plain success, which is
    // the exact bug app#1150 fixed. An ABSENT key is not a surprise — an older
    // server simply doesn't send one — so it stays quiet.
    if (rawWarnings !== undefined && !Array.isArray(rawWarnings)) {
        console.log(chalk.gray('  Server returned warnings in an unrecognized shape; unresolved declarations may not be listed.'));
    }

    for (const warning of warnings) {
        console.log(chalk.yellow(`  ⚠ ${warning}`));
    }
    // A docs warning does not hold the variable back (it still arrives, with
    // level "none"), so the footer is only true when some warning is not a docs one.
    const hasNonDocsWarning = Array.isArray(rawWarnings)
        && rawWarnings.some((w: SyncYamlWarning) => w?.reason !== 'docs_path_not_found' && w?.reason !== 'docs_not_granted');
    if (hasNonDocsWarning) {
        console.log(chalk.yellow("  These variables won't get a value from this declaration until the named resource exists (a value set in the dashboard still applies)."));
    }
}

/**
 * Returns true only when a 404 on the environment-specific project lookup
 * will cause the deploy command to abort (non-production environment and
 * --create was not passed). On these paths the workspace-mismatch warning
 * should print. On all success/create paths it must be suppressed.
 */
export function shouldPrintWorkspaceMismatch(environment: string, willCreate: boolean): boolean {
    return environment !== 'production' && !willCreate;
}

/**
 * Printed (after the server's own message) when a free-plan tenant hits the
 * dev/staging environment gate in a non-interactive context, or declines the
 * interactive fallback prompt.
 */
export const PLAN_LIMIT_NON_INTERACTIVE_HINT = 'Hint: pass -e production, or upgrade your plan for dev/staging environments.';

/**
 * True when `error` is the app's 422 response for a free-plan tenant hitting
 * the multi-environment gate on project auto-create:
 * `{ error: { code: 'plan_limit_reached', limit: 'multi_env', plan, max } }`.
 */
export function isPlanLimitReachedError(error: any): boolean {
    const data = error?.response?.data;
    return error?.response?.status === 422
        && data?.error?.code === 'plan_limit_reached'
        && data?.error?.limit === 'multi_env';
}

/**
 * POST /api/v1/projects to create a new environment-project record. Returns
 * the resolved slug (server-echoed slug, falling back to the requested one).
 * Throws the raw axios error on failure — callers decide how to handle it.
 */
async function createEnvironmentProject(
    config: { host: string; apiKey: string; workspaceId?: string },
    projectName: string,
    environment: string
): Promise<string> {
    const requestedSlug = buildProjectSlug(projectName, environment);
    const createResponse = await axios.post(`${config.host}/api/v1/projects`, {
        name: projectName,
        slug: requestedSlug,
        environment: environment,
    }, {
        headers: getApiHeaders(config, 'application/json'),
    });
    const slug = createResponse.data.slug || requestedSlug;
    if (process.env.SOLIDACTIONS_DEPLOY_DEBUG === '1') {
        process.stderr.write(`[deploy-debug] requestedSlug=${requestedSlug} responseSlug=${createResponse.data.slug ?? '(missing)'} responseName=${createResponse.data.name ?? '(missing)'} resolvedSlug=${slug}\n`);
    }
    return slug;
}

/**
 * Handles a 422 plan_limit_reached/multi_env error from the env-project
 * auto-create call (billing v0.5: free-plan tenants only get production).
 *
 * Interactive TTYs are offered a y/N fallback to production; declining exits
 * 1 with an upgrade hint. Non-interactive callers (CI, agents) never see a
 * prompt — they get the same hint and exit 1 immediately, so the command
 * never hangs waiting for input that will never arrive.
 *
 * On confirmed fallback, resolves (and creates if necessary) the production
 * project and returns its slug. Every other path calls process.exit(1) and
 * never returns.
 */
export async function handlePlanLimitReached(
    config: { host: string; apiKey: string; workspaceId?: string },
    projectName: string,
    error: any,
    productionExists: boolean | null,
    productionSlug: string | null
): Promise<string> {
    const serverMessage: string = error.response?.data?.message || 'Your plan does not support additional environments.';
    console.error(chalk.red(serverMessage));

    if (!process.stdin.isTTY) {
        console.error(chalk.yellow(PLAN_LIMIT_NON_INTERACTIVE_HINT));
        process.exit(1);
    }

    const response = await prompts({
        type: 'confirm',
        name: 'proceed',
        message: 'Your plan has a single production environment — deploy to production instead?',
        initial: false,
    });

    if (!response.proceed) {
        console.error(chalk.yellow(PLAN_LIMIT_NON_INTERACTIVE_HINT));
        process.exit(1);
    }

    if (productionExists === true && productionSlug !== null) {
        return productionSlug;
    }

    try {
        return await createEnvironmentProject(config, projectName, 'production');
    } catch (prodError: any) {
        if (prodError.response?.status === 401) {
            console.error(chalk.red(authFailedLine(config.host)));
        } else {
            console.error(chalk.red('Failed to create project:'), prodError.response?.data?.message || prodError.message);
        }
        process.exit(1);
    }
}

export async function deploy(projectName: string, sourcePath?: string, options: DeployOptions = {}) {
    const config = await requireConfigWithWorkspace();

    let workspaceMismatchPrinted = false;
    const printWorkspaceMismatchOnce = (error: any) => {
        if (workspaceMismatchPrinted) return;
        const msg = error.response?.data?.message;
        if (typeof msg === 'string' && /Project .+ not found in your active workspace/.test(msg)) {
            console.error(chalk.yellow(msg));
            console.error('');
            workspaceMismatchPrinted = true;
        }
    };

    const sourceDir = sourcePath ? path.resolve(sourcePath) : process.cwd();

    // Capture whether -e was explicitly passed by the caller. Commander leaves
    // options.env as undefined when no default is set and the flag is omitted.
    const explicitEnv: string | undefined = options.env;

    if (!fs.existsSync(sourceDir)) {
        console.error(chalk.red(`Source directory not found: ${sourceDir}`));
        process.exit(1);
    }

    // Non-blocking: AI assistants work measurably better with the skill files
    // (field report: a 600-line skill file cracked the env-scope bug).
    if (!hasSolidActionsSkills(sourceDir)) {
        for (const line of SKILLS_TIP_LINES) {
            console.log(chalk.yellow(line));
        }
    }

    // -------------------------------------------------------------------------
    // First-deploy check — must happen BEFORE we apply any env default so that
    // first-time deploys without -e get a helpful error prompting a deliberate
    // environment choice, instead of silently defaulting. (Any environment can
    // stand alone — production is not required to exist first.)
    // -------------------------------------------------------------------------
    let productionExists: boolean | null = null; // null = unknown (error path)
    let productionSlug: string | null = null;

    try {
        const prodResponse = await getProjectBySlugOrCanonical(config, projectName, slugifyName(projectName) === '' ? '' : buildProjectSlug(projectName, 'production'));
        productionExists = true;
        productionSlug = prodResponse.data.slug || prodResponse.data.name;
    } catch (error: any) {
        if (error.response?.status === 404) {
            productionExists = false;
            // Project doesn't exist yet — this is the normal first-deploy path.
            // Do NOT print a warning here; the deploy proceeds to create/deploy successfully.
        } else if (error.response?.status === 401) {
            // The key is rejected before the deploy even starts: name the host
            // that refused it like every other command's 401.
            console.error(chalk.red(authFailedLine(config.host)));
            process.exit(1);
        } else {
            // 5xx, network error, etc. — fail conservatively rather
            // than treating the project as non-existent and potentially creating it.
            console.error(chalk.red('Failed to check project existence:'), error.response?.data?.message || error.message);
            process.exit(1);
        }
    }

    // Decision: if this is the first deploy (project doesn't exist yet) and no -e
    // flag was given, prompt the user to choose an environment explicitly so the
    // first deploy is deliberate. Any environment can be the first one.
    if (productionExists === false && explicitEnv === undefined) {
        console.error(chalk.red(`\nThis is the first deploy of "${projectName}" — please pick an environment explicitly:\n`));
        console.error(`  solidactions project deploy ${projectName} <path> -e production    # most projects start here`);
        console.error(`  solidactions project deploy ${projectName} <path> -e dev            # start in dev (no production required first)`);
        console.error(`  solidactions project deploy ${projectName} <path> -e staging        # start in staging`);
        console.error(chalk.gray('\nTip: production is the usual default, but any environment can stand alone — pick whichever you want this project to start with.'));
        process.exit(1);
    }

    // Apply default: if production already exists and the user didn't pass -e,
    // use 'dev' — this preserves existing behavior for mature projects.
    // `let`, not `const`: a free-plan 422 (plan_limit_reached/multi_env) on the
    // env-project auto-create below can fall the deploy back to production.
    let environment = explicitEnv ?? 'dev';

    let envLabel = environment !== 'production' ? ` (${environment})` : '';
    console.log(chalk.blue(`Deploying to project "${projectName}"${envLabel}...`));
    console.log(chalk.gray(`Source: ${sourceDir}`));

    // Validate project structure before deploying
    console.log(chalk.gray('Validating project structure...'));
    const validation = validateProject(sourceDir);

    // Parse solidactions.yaml for env config
    const solidactionsPath = path.join(sourceDir, 'solidactions.yaml');
    let yamlConfig: SolidActionsConfig | null = null;
    try {
        const configContent = fs.readFileSync(solidactionsPath, 'utf8');
        yamlConfig = yaml.load(configContent) as SolidActionsConfig;
    } catch {
        // Config parsing errors are handled by validateProject
    }

    if (validation.warnings.length > 0) {
        for (const warning of validation.warnings) {
            console.log(chalk.yellow(`⚠ ${warning}`));
        }
    }

    if (!validation.valid) {
        console.error(chalk.red('\nDeployment failed - validation errors:\n'));
        for (const error of validation.errors) {
            console.error(chalk.red(`  ✗ ${error}`));
        }
        console.error('');
        process.exit(1);
    }

    console.log(chalk.green('✓ Project structure validated'));

    const appFolder = appFilesFolder(yamlConfig);
    if (options.appName !== undefined && appFolder === undefined) {
        console.error(chalk.red('--app-name needs a built folder: add "files: <folder>" under app: in solidactions.yaml.'));
        process.exit(1);
    }

    // Bundle tsx code pages before any project lookup or creation: a page
    // that fails to bundle must not create a remote project (or sync
    // anything); nothing is uploaded on this path. --config-only syncs
    // YAML env declarations without building and never touches pages, so
    // it skips bundling (a broken tsx page must not block a config-only
    // sync); the empty map keeps the later payload call compiling on
    // that path (unreachable after the early return below).
    const pageFiles = listCodePages(yamlConfig ?? {});
    let bundledPages: Map<string, PageBundle> = new Map();
    if (!options.configOnly) {
        const bundled = await bundleCodePages(sourceDir, pageFiles);
        if (bundled.errors.length > 0) {
            console.error(chalk.red('Page bundling failed; nothing was uploaded:'));
            for (const line of bundled.errors) console.error(chalk.red(line));
            process.exit(1);
        }
        bundledPages = bundled.bundles;
    }

    // Check if the target environment's project record exists; create if needed.
    // For production deploys where we already confirmed existence above, reuse
    // the cached slug to avoid a duplicate GET.
    let projectSlug = projectName;
    try {
        if (environment === 'production' && productionExists === true && productionSlug !== null) {
            // Already confirmed — skip the re-lookup.
            projectSlug = productionSlug;
        } else {
            // For non-production environments, append the environment to the slug for lookup
            const lookupSlug = environment === 'production'
                ? projectName
                : `${projectName}-${environment}`;

            const checkResponse = await getProjectBySlugOrCanonical(config, lookupSlug, slugifyName(projectName) === '' ? '' : buildProjectSlug(projectName, environment));
            projectSlug = checkResponse.data.slug || checkResponse.data.name;
        }
    } catch (error: any) {
        if (error.response?.status === 404) {
            // For non-production environments, require --create or give a clear hint.
            // Only print the workspace-mismatch warning on this abort path — not on
            // the success/create path (shouldPrintWorkspaceMismatch guards this).
            if (shouldPrintWorkspaceMismatch(environment, options.create ?? false)) {
                printWorkspaceMismatchOnce(error);
                console.error(chalk.red(`\nProject "${projectName}" doesn't have a ${environment} environment.\n`));
                console.error(`  If production is the intended target:`);
                console.error(`    solidactions project deploy ${projectName} <path> -e production`);
                console.error('');
                console.error(`  If you really want a new ${environment} environment:`);
                console.error(`    solidactions project deploy ${projectName} <path> -e ${environment} --create`);
                process.exit(1);
            }

            console.log(chalk.yellow(`Project "${projectName}"${envLabel} not found. Creating...`));
            try {
                projectSlug = await createEnvironmentProject(config, projectName, environment);
                console.log(chalk.green(`Project "${projectName}"${envLabel} created.`));
            } catch (createError: any) {
                if (isPlanLimitReachedError(createError)) {
                    // Free-plan tenant hit the multi_env gate. handlePlanLimitReached()
                    // exits(1) on every path except a confirmed fallback to production.
                    projectSlug = await handlePlanLimitReached(config, projectName, createError, productionExists, productionSlug);
                    environment = 'production';
                    envLabel = '';
                    console.log(chalk.blue(`Deploying to project "${projectName}" (production) instead.`));
                } else if (createError.response?.status === 401) {
                    console.error(chalk.red(authFailedLine(config.host)));
                    process.exit(1);
                } else {
                    console.error(chalk.red('Failed to create project:'), createError.response?.data?.message || createError.message);
                    process.exit(1);
                }
            }
        } else if (error.response?.status === 401) {
            console.error(chalk.red(authFailedLine(config.host)));
            process.exit(1);
        } else {
            console.error(chalk.red('Failed to check project:'), error.response?.data?.message || error.message);
            process.exit(1);
        }
    }

    const base = readSandboxBase(sourceDir);
    const guardedBase = base?.slug === projectSlug ? base : null;
    const guardedBaseWire = guardedBase ? baseWireValue(guardedBase) : null;
    const staleBaseLine = () => `The dev copy moved since you pulled. Run "solidactions project pull ${projectSlug} . --yes" and redo your change.`;

    // --config-only: sync YAML env declarations without building
    if (options.configOnly) {
        if (!yamlConfig) {
            console.error(chalk.red('Cannot sync config: solidactions.yaml not found or invalid.'));
            process.exit(1);
        }

        try {
            await pushYamlDeclarations(config, projectSlug, yamlConfig, guardedBaseWire ?? undefined, options.overrideSourceOfTruth);
        } catch (error: any) {
            const refusal = sourceOfTruthRefusal(error.response?.status, error.response?.data);
            if (error.response?.status === 409 && error.response.data?.code === 'stale_base') {
                console.error(chalk.red(staleBaseLine()));
            } else if (refusal !== null) {
                console.error(chalk.red(refusal));
            } else if (error.response?.status === 401) {
                console.error(chalk.red(authFailedLine(config.host)));
            } else {
                console.error(chalk.red(`Config sync FAILED: ${error.response?.data?.message || error.message}`));
            }
            process.exit(1);
        }
        console.log(chalk.green(`✓ Config synced for ${projectSlug}${envLabel}`));
        return;
    }

    // Provenance is optional, best effort, and collected before archiving so
    // the deploy artifact itself can never make the source look dirty.
    const sourceMetadata = safeCollectSourceMetadata(
        sourceDir,
        options,
        (directory) => collectSourceMetadata(directory, process.env, (hint) => {
            console.log(chalk.yellow(`Git provenance hint: ${hint}`));
        }),
    );
    if (sourceMetadata && yamlConfig?.workflows) {
        console.log(chalk.gray(`Revision to upload (client-reported): ${formatRevisionSummary(sourceMetadata)}`));
    }

    let pageBodies: Map<string, string>;
    try {
        pageBodies = readPageBodies(sourceDir, pageFiles.filter(page => !bundledPages.has(page.slug)));
    } catch (error: any) {
        console.error(chalk.red(`Failed to read page: ${error.message}`));
        process.exit(1);
    }

    const codeRef = sourceMetadata ? {
        branch: sourceMetadata.branch,
        short_sha: sourceMetadata.short_sha,
        commit_sha: sourceMetadata.commit_sha,
        dirty: sourceMetadata.dirty,
    } : null;

    // Functions sync runs before the workflow archive build (spec 3.1): the
    // server compiles and uploads each code function on its own. Editor
    // pointers are never sent (listCodeFunctions skips them).
    const functionFiles = listCodeFunctions(yamlConfig ?? {});
    let functionSources: Map<string, string>;
    try {
        functionSources = readFunctionSources(sourceDir, functionFiles);
    } catch (error: any) {
        console.error(chalk.red(`Failed to read function: ${error.message}`));
        process.exit(1);
    }
    const functionsPayload = buildFunctionsSyncPayload(functionFiles, functionSources, codeRef);
    if (guardedBaseWire !== null) functionsPayload.base_source_hash = guardedBaseWire;
    const functionsResult = await syncFunctions(config, projectSlug, withOverrideSourceOfTruth(functionsPayload, options.overrideSourceOfTruth));
    if (functionsResult.httpStatus === 409 && functionsResult.body?.code === 'stale_base') {
        console.error(chalk.red(staleBaseLine()));
        process.exit(1);
    }
    const functionsRefusal = sourceOfTruthRefusal(functionsResult.httpStatus, functionsResult.body);
    if (functionsRefusal !== null) {
        console.error(chalk.red(functionsRefusal));
        process.exit(1);
    }
    const functionRows = functionsResult.body?.functions ?? [];
    const retiredFunctions = functionsResult.body?.retired ?? [];
    const retireErrors = functionsResult.body?.retire_errors ?? [];
    const functionsInput = { httpStatus: functionsResult.httpStatus, transportError: functionsResult.transportError, sentFunctionCount: functionFiles.length };
    const functionsFailure = formatFunctionsSyncFailure({ ...functionsInput, body: functionsResult.body });
    for (const line of formatFunctionsSummary(functionRows, retiredFunctions, retireErrors)) console.log(line);
    if (functionsFailure) console.error(chalk.red(functionsFailure));
    const functionsOutcome = functionsSyncOutcome({ ...functionsInput, body: functionsResult.body, rows: functionRows, retireErrors });

    // The server's hash of the source this deploy saved; the app files say they were built from it.
    let savedSourceHash: string | null = null;

    const finishDeploy = async ({ deploymentId, buildFailed }: { deploymentId: string | null; buildFailed: boolean }): Promise<never> => {
        let yamlSyncFailed = false;
        if (yamlConfig) {
            try {
                await pushYamlDeclarations(config, projectSlug, yamlConfig, undefined, options.overrideSourceOfTruth);
            } catch (error: any) {
                yamlSyncFailed = true;
                if (error.response?.status === 401) {
                    console.error(chalk.red(authFailedLine(config.host)));
                } else {
                    console.error(chalk.red(`Config sync FAILED: ${error.response?.data?.message || error.message}`));
                }
            }
        }
        for (const warning of emptyColourWarnings(yamlConfig?.app)) console.log(chalk.yellow(warning));
        const appResult = await syncApp(config, projectSlug, withOverrideSourceOfTruth(buildAppSyncPayload(yamlConfig ?? {}), options.overrideSourceOfTruth));
        const appSummary = formatAppSync(appResult, yamlConfig?.app != null);
        if (appResult.httpStatus === 401) console.error(chalk.red(authFailedLine(config.host)));
        for (const line of appSummary.lines) {
            if (appSummary.failed) console.error(chalk.red(line));
            else console.log(line.startsWith('✓') ? chalk.green(line) : line);
        }
        yamlSyncFailed = yamlSyncFailed || appSummary.failed;
        const payload = buildPagesSyncPayload(pageFiles, pageBodies, deploymentId, codeRef, bundledPages);
        const result = await syncPages(config, projectSlug, withOverrideSourceOfTruth(payload, options.overrideSourceOfTruth));
        const rows = result.body?.pages ?? [];
        const trashed = result.body?.trashed ?? [];
        const trashErrors = result.body?.trash_errors ?? [];
        const input = { httpStatus: result.httpStatus, transportError: result.transportError, sentPageCount: pageFiles.length };
        const failure = formatPagesSyncFailure({ ...input, body: result.body });
        for (const line of formatPagesSummary(rows, trashed, trashErrors)) console.log(line);
        if (failure) console.error(chalk.red(failure));
        const pagesOutcome = pagesSyncOutcome({ ...input, rows, trashErrors, stamp: result.body?.stamp });
        const outcome = joinSyncOutcomes(functionsOutcome, pagesOutcome);
        let exitCode: number = terminalExitCode({ buildFailed, yamlSyncFailed, outcome });
        // Last on purpose: the source is saved and the functions are synced before the files go live.
        // After a failed step the old files stay live, so the page never gets ahead of its functions.
        if (appFolder !== undefined) {
            if (exitCode !== 0) {
                console.error(chalk.red('App files not published: this deploy had errors (see above). Fix them, then deploy again.'));
            } else if (!(await publishAppFiles({
                config,
                projectSlug,
                sourceDir,
                folder: appFolder,
                sourceHash: savedSourceHash,
                appName: options.appName,
                overrideSourceOfTruth: options.overrideSourceOfTruth,
            }))) {
                exitCode = 1;
            }
        }
        process.exit(exitCode);
    };

    // Plan the file list BEFORE creating the archive write stream so a walk error
    // (permission error, unreadable dir) aborts cleanly with no orphan tarball.
    let plan: ReturnType<typeof planDeployFiles>;
    try {
        plan = planDeployFiles(sourceDir, yamlConfig);
    } catch (error: any) {
        console.error(chalk.red('Deployment failed:'));
        console.error(error.message);
        process.exit(1);
    }

    const archiveLocation = createDeployArchiveLocation();
    const archivePath = archiveLocation.archivePath;
    let archiveCleaned = false;
    const cleanupArchive = () => {
        if (!archiveCleaned) {
            archiveCleaned = true;
            archiveLocation.cleanup();
        }
    };

    // Summary line so silent truncation never reads as "shipped everything".
    const parts: string[] = ['.env excluded'];
    if (plan.summary.gitignoreApplied) {
        parts.push('.gitignore applied');
    }
    if (plan.summary.excludeRuleCount > 0) {
        parts.push(`${plan.summary.excludeRuleCount} exclude rule${plan.summary.excludeRuleCount === 1 ? '' : 's'}`);
    }
    console.log(chalk.gray(`Bundling ${plan.files.length} files (${parts.join('; ')})`));

    if (plan.summary.symlinksSkipped.length > 0) {
        console.log(chalk.yellow(`⚠ Skipped ${plan.summary.symlinksSkipped.length} symlink(s) (not followed): ${plan.summary.symlinksSkipped.join(', ')}`));
    }

    const archive = await createTarArchive({ gzip: true, gzipOptions: { level: 9 } });
    const output = fs.createWriteStream(archivePath);

    output.on('close', async () => {
        console.log(chalk.gray(`Archived ${archive.pointer()} total bytes`));

        try {
            const hash = createHash('md5');
            for await (const chunk of fs.createReadStream(archivePath)) {
                hash.update(chunk);
            }
            const uploadedArchiveMd5 = hash.digest('hex');
            archiveMd5 = uploadedArchiveMd5;
            const form = buildDeployForm(archivePath, sourceMetadata);
            if (guardedBaseWire !== null) {
                form.append('base_source_hash', guardedBaseWire);
            }
            if (!yamlConfig?.workflows) {
                form.append('build', '0');
            }
            if (options.paused) {
                form.append('paused', '1');
            }
            if (options.overrideSourceOfTruth === true) {
                form.append('override_source_of_truth', '1');
            }

            console.log(chalk.yellow('Uploading...'));
            if (process.env.SOLIDACTIONS_DEPLOY_DEBUG === '1') {
                process.stderr.write(`[deploy-debug] POST ${displayHost(config.host)}/api/v1/projects/${projectSlug}/deploy (workspace=${config.workspaceId ?? '(none)'})\n`);
            }

            const deployResponse = await axios.post(`${config.host}/api/v1/projects/${projectSlug}/deploy`, form, {
                headers: {
                    ...form.getHeaders(),
                    ...getApiHeaders(config),
                },
                maxContentLength: Infinity,
                maxBodyLength: Infinity
            });
            savedSourceHash = typeof deployResponse.data?.source_hash === 'string' ? deployResponse.data.source_hash : null;
            if (guardedBase) {
                if (deployResponse.data?.source_hash === uploadedArchiveMd5) {
                    writeSandboxBase(sourceDir, { source_hash: uploadedArchiveMd5, slug: guardedBase.slug, restored_at: new Date().toISOString() });
                } else {
                    console.log(chalk.yellow('The server stored different bytes than this deploy uploaded; base.json was left unchanged.'));
                }
            }
            for (const line of driftWarningLines(deployResponse.data)) {
                console.log(chalk.yellow(line));
            }
            if (!yamlConfig?.workflows) {
                console.log(chalk.green('Source archived.'));
                cleanupArchive();
                return await finishDeploy({ deploymentId: null, buildFailed: false });
            }
            const acceptedDeployment = parseDeployAcceptance(deployResponse.data);
            if (acceptedDeployment.sourceMetadataRejected) {
                console.log(chalk.yellow(
                    `Warning: optional source metadata was not accepted (${acceptedDeployment.sourceMetadataRejected}); deployment continues.`,
                ));
            }
            if (process.env.SOLIDACTIONS_DEPLOY_DEBUG === '1') {
                process.stderr.write(
                    `[deploy-debug] accepted deployment=${acceptedDeployment.deploymentId ?? '(legacy response)'} metadata=${acceptedDeployment.sourceMetadata ? 'normalized' : 'none'}\n`,
                );
            }

            console.log(chalk.green('Deployment successfully queued!'));
            console.log(chalk.yellow('Waiting for build to complete...\n'));
            if (process.env.SOLIDACTIONS_DEPLOY_DEBUG === '1') {
                process.stderr.write(`[deploy-debug] poll URL = ${displayHost(config.host)}/api/v1/projects/${projectSlug} (workspace=${config.workspaceId ?? '(none)'})\n`);
            }

            // Poll for completion
            startDeployStatusPoll({
                read: async () => {
                    const response = await axios.get(projectStatusUrl(config.host, projectSlug), {
                        headers: getApiHeaders(config),
                    });
                    return response.data;
                },
                schedule: (tick) => {
                    const poll = setInterval(tick, 1000);
                    return () => clearInterval(poll);
                },
                maxAttempts: 600, // 10 minutes of inactivity timeout
                onLog: (newContent) => {
                    process.stdout.write(chalk.gray(newContent));
                    if (!newContent.endsWith('\n')) {
                        process.stdout.write('\n');
                    }
                },
                onWaiting: () => console.log(chalk.gray('Still waiting for build to start...')),
                onDeployed: async () => {
                    console.log(chalk.green(`\n✓ Deployed to ${projectSlug}${envLabel}!`));

                    try {
                        const confirmedProject = await confirmDeploymentWithRetry(
                            acceptedDeployment.deploymentId,
                            () => fetchDeploymentConfirmation(config, projectSlug),
                        );
                        for (const line of formatDeploymentConfirmation(
                            confirmedProject,
                            acceptedDeployment.deploymentId,
                            acceptedDeployment.sourceMetadataRejected,
                        )) {
                            console.log(line);
                        }
                    } catch {
                        console.log(chalk.yellow(
                            'Build finished; server revision confirmation was unavailable.',
                        ));
                    }

                    if (yamlConfig && shouldPrintWebhookSecretNotice(yamlConfig.workflows ?? [])) {
                        const envFlag = environment !== 'dev' ? ` -e ${environment}` : '';
                        console.log('');
                        console.log(chalk.blue(`ℹ  Webhook secret: run \`solidactions webhook secret ${slugifyName(projectName) || projectName}${envFlag}\` to retrieve the generated secret.`));
                        console.log(chalk.gray(`   Set the same value in your sender (e.g. Telegram setWebhook secret_token).`));
                    }

                    if (options.paused) {
                        console.log('');
                        if (acceptedDeployment.schedulesPaused === true) {
                            console.log(chalk.green('Schedules deployed paused.'));
                            console.log(chalk.gray(`Enable one when ready with: solidactions schedule enable ${projectSlug} <schedule-id>`));
                        } else {
                            console.log(chalk.yellow(
                                'Warning: server did not acknowledge paused schedules; verify schedules before relying on them being paused.',
                            ));
                        }
                    }

                    const hintLines = formatScheduleHints(await fetchScheduleHints(config, projectSlug));
                    if (hintLines.length > 0) {
                        console.log('');
                        console.log(chalk.yellow(hintLines[0]));
                        for (const line of hintLines.slice(1)) {
                            console.log(chalk.gray(line));
                        }
                    }
                },
                onFailed: (build_log) => {
                    console.error(chalk.red('\n✗ Build Failed!'));
                    if (build_log) {
                        console.log(chalk.yellow('\n--- Full Build Log ---'));
                        console.log(chalk.gray(build_log));
                        console.log(chalk.yellow('--- End Build Log ---\n'));
                    }
                },
                onTimeout: () => console.error(chalk.red('\nTimeout waiting for build. It might still finish.')),
                finalize: async (buildFailed) => {
                    cleanupArchive();
                    await finishDeploy({ deploymentId: acceptedDeployment.deploymentId, buildFailed });
                },
            });

        } catch (error: any) {
            console.error(chalk.red('Deployment failed:'));
            if (error.response) {
                const refusal = sourceOfTruthRefusal(error.response.status, error.response.data);
                if (error.response.status === 409 && error.response.data?.code === 'stale_base') {
                    console.error(chalk.red(staleBaseLine()));
                } else if (refusal !== null) {
                    console.error(chalk.red(refusal));
                } else if (error.response.status === 404) {
                    console.error("Project not found.");
                } else if (error.response.status === 401) {
                    console.error(chalk.red(authFailedLine(config.host)));
                } else {
                    console.error(chalk.red(formatApiFailure(error.response.status, error.response.data)));
                }
            } else {
                console.error(error.message);
            }
            cleanupArchive();
            process.exit(1);
        }
    });

    archive.on('error', (err) => {
        cleanupArchive();
        console.error(chalk.red('Deployment failed:'));
        console.error(err.message);
        process.exit(1);
    });

    output.on('error', (err) => {
        cleanupArchive();
        console.error(chalk.red('Deployment failed:'));
        console.error(err.message);
        process.exit(1);
    });

    archive.pipe(output);

    // User code goes under tenantcode/ so it never conflicts with our Dockerfile.
    // Add each planned file explicitly (per-file walk computed above).
    for (const relPosixPath of plan.files) {
        const absPath = path.join(sourceDir, relPosixPath);
        archive.file(absPath, { name: 'tenantcode/' + relPosixPath });
    }

    // Dockerfile always at archive root, referencing tenantcode/
    const universalDockerfile = [
        'FROM node:24-alpine',
        'WORKDIR /app',
        'COPY tenantcode/package.json tenantcode/package-lock.json* ./',
        'RUN npm install',
        'COPY tenantcode/ .',
        'RUN npm run build',
    ].join('\n') + '\n';

    archive.append(universalDockerfile, { name: 'Dockerfile' });

    // --no-cache / --force-rebuild: inject a unique random-content file so all
    // cache layers (Blaxel content hash, S3 context.tar MD5, BuildKit COPY .)
    // see a new directory fingerprint and are forced to rebuild from scratch.
    const buster = cacheBusterEntry(options.noCache ?? false);
    if (buster) {
        console.log(chalk.yellow('🔄 --no-cache: injecting cache-buster, forcing a fresh build'));
        archive.append(buster.content, { name: buster.name });
    }

    await archive.finalize();
}

/**
 * Returns true if any workflow in the project has a webhook trigger that
 * uses HMAC or header authentication (i.e. requires a shared secret).
 * Used to gate the post-deploy notice pointing authors to `webhook secret`.
 */
export function shouldPrintWebhookSecretNotice(
    workflows: { trigger?: string; webhook?: { auth?: string } }[]
): boolean {
    return workflows.some(wf => {
        if (wf.trigger !== 'webhook') {
            return false;
        }
        const auth = wf.webhook?.auth ?? 'hmac';
        return auth === 'hmac' || auth === 'header';
    });
}
