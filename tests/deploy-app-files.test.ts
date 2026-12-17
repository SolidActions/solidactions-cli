/**
 * cli#290: `project deploy` publishes the app's built folder as its last step,
 * `app rollback` goes back, and `ai init` writes the app rules.
 *
 * Test-double policy: spawns the real built CLI (dist/index.js) against a real
 * in-process HTTP server and real temporary folders. No mock/spy/stub libraries.
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { extract } from 'tar';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { writeGlobal } from './helpers';

const CLI = path.resolve(__dirname, '../dist/index.js');
const HASH = 'c'.repeat(32);
const LIVE = `Source saved (${HASH}). App files live at https://demo-app.apps.example.test (2 files).`;
const NOT_FOUND = `Source saved (${HASH}). No app files published: the folder "dist" was not found. Build the app, then run solidactions project deploy again.`;
const APP_YAML = 'app:\n  files: dist\n';
const FUNCTION_YAML = 'functions:\n  - id: hello\n    name: Hello\n    file: functions/hello.ts\n';
const FUNCTION_FILE = { 'functions/hello.ts': 'export default async () => ({})\n' };
const BUILT = { 'dist/index.html': '<h1>hi</h1>', 'dist/assets/app.js': 'console.log(1)' };

interface Captured { method: string; url: string; contentType: string; body: Buffer; }

let server: http.Server;
let port: number;
let requests: Captured[] = [];
let appFilesAnswer: { status: number; body: unknown };
let appSyncStatus = 200;
let root: string;
let home: string;
let cwd: string;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
            const url = req.url ?? '';
            if (url.startsWith('/raw/')) {
                res.writeHead(200, { 'Content-Type': 'text/plain' });
                res.end('stub content');
                return;
            }
            requests.push({ method: req.method ?? '', url, contentType: req.headers['content-type'] ?? '', body: Buffer.concat(chunks) });
            const answer = (status: number, body: unknown) => {
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(body));
            };
            if (url.endsWith('/app-files') || url.endsWith('/app-files/rollback')) return answer(appFilesAnswer.status, appFilesAnswer.body);
            if (url.endsWith('/app/sync')) {
                return answer(appSyncStatus, appSyncStatus === 200 ? { outcome: 'unchanged' } : { errors: { 'app.sidebar': ['Nope.'] } });
            }
            if (req.method === 'POST' && url.endsWith('/deploy')) return answer(200, { stored: true, source_hash: HASH });
            if (req.method === 'GET') return answer(200, { slug: 'demo-app', status: 'deployed' });
            answer(200, {});
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => {
        port = (server.address() as { port: number }).port;
        resolve();
    }));
});

afterAll(() => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))));

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cli-app-files-'));
    home = path.join(root, 'home');
    cwd = path.join(root, 'work');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(cwd, { recursive: true });
    writeGlobal(home, { host: `http://127.0.0.1:${port}`, apiKey: 'test-key', workspaceId: 'workspace-1' });
    requests = [];
    appSyncStatus = 200;
    appFilesAnswer = { status: 201, body: { release_id: 'rel-1', source_saved: true, message: LIVE } };
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(files: Record<string, string>): void {
    for (const [name, content] of Object.entries(files)) {
        const file = path.join(cwd, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    }
}

function runCli(args: string[], extraEnv: Record<string, string> = {}): Promise<{ stdout: string; stderr: string; status: number | null }> {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SOLIDACTIONS_NO_AGENT_NUDGES: '1', FORCE_COLOR: '0', ...extraEnv };
    delete env.SOLIDACTIONS_HOST;
    delete env.SOLIDACTIONS_API_KEY;
    delete env.SOLIDACTIONS_WORKSPACE_ID;
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [CLI, ...args], { cwd, env });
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
}

const deploy = (...extra: string[]) => runCli(['project', 'deploy', 'demo-app', cwd, '-e', 'production', '--no-git-metadata', ...extra]);
const published = () => requests.filter((r) => r.url.endsWith('/app-files'));
const writes = () => requests.filter((r) => r.method !== 'GET');

/** One multipart field's bytes, or null when the field was not sent. */
function part(request: Captured, name: string): Buffer | null {
    const boundary = request.contentType.match(/boundary=(.+)$/)?.[1];
    const at = request.body.indexOf(`name="${name}"`);
    if (!boundary || at < 0) return null;
    const start = request.body.indexOf('\r\n\r\n', at) + 4;
    return request.body.subarray(start, request.body.indexOf(`\r\n--${boundary}`, start));
}

async function archivedFiles(bytes: Buffer): Promise<string[]> {
    const file = path.join(root, 'sent.tar.gz');
    const unpacked = path.join(root, 'unpacked');
    fs.writeFileSync(file, bytes);
    fs.mkdirSync(unpacked);
    // tar 8's extract() takes file/input and returns a promise (no `sync`
    // option); awaiting it waits for every entry to land.
    await extract({ file, cwd: unpacked });
    return (fs.readdirSync(unpacked, { recursive: true }) as string[])
        .filter((name) => fs.statSync(path.join(unpacked, name)).isFile())
        .sort();
}

describe('project deploy publishes the built folder', { timeout: 30_000 }, () => {
    it('saves the source first, then sends only the folder contents and prints the server message last', async () => {
        write({ 'solidactions.yaml': APP_YAML, ...BUILT, 'dist/.env': 'A=1', 'dist/.vite/manifest.json': '{}' });
        fs.symlinkSync(path.join(cwd, 'solidactions.yaml'), path.join(cwd, 'dist/link.yaml'));

        const result = await deploy();

        expect(result.status).toBe(0);
        expect(published()).toHaveLength(1);
        const publish = requests[requests.length - 1];
        expect(publish).toMatchObject({ method: 'POST', url: '/api/v1/projects/demo-app/app-files' });
        expect(requests.some((r) => r.url === '/api/v1/projects/demo-app/deploy')).toBe(true);
        expect(part(publish, 'source_hash')!.toString()).toBe(HASH);
        expect(part(publish, 'app_name')).toBeNull();
        expect(await archivedFiles(part(publish, 'source')!)).toEqual(['assets/app.js', 'index.html']);
        expect(result.stdout).toContain('Not published (dot files and links are never published): .env, .vite, link.yaml');
        expect(result.stdout.trimEnd().split('\n').pop()).toBe(LIVE);
    });

    it('sends --app-name as app_name and a function\'s app switch in the functions sync', async () => {
        write({ 'solidactions.yaml': `${APP_YAML}${FUNCTION_YAML}    app: true\n`, ...FUNCTION_FILE, ...BUILT });

        const result = await deploy('--app-name', 'my-shop');

        expect(result.status).toBe(0);
        expect(part(published()[0], 'app_name')!.toString()).toBe('my-shop');
        const sync = requests.find((r) => r.url.endsWith('/functions/sync'))!;
        expect(JSON.parse(sync.body.toString()).functions[0].app).toBe(true);
    });

    it.each([
        ['is missing', () => {}],
        ['is empty', () => fs.mkdirSync(path.join(cwd, 'dist'))],
        ['holds only dot files', () => write({ 'dist/.keep': '' })],
    ])('says no app files were published and exits 1 when the folder %s', async (_case, arrange) => {
        write({ 'solidactions.yaml': APP_YAML });
        arrange();

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(published()).toHaveLength(0);
        expect(result.stdout).toContain(NOT_FOUND);
    });

    it('prints the server\'s refusal and exits 1', async () => {
        write({ 'solidactions.yaml': APP_YAML, ...BUILT });
        appFilesAnswer = { status: 409, body: { error: 'name_taken', message: 'The name "demo-app" is taken.' } };

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`Source saved (${HASH}). App files not published: The name "demo-app" is taken.`);
    });

    it.each([
        [['--override-source-of-truth'], '1'],
        [[] as string[], undefined],
    ])('sends override_source_of_truth to app-files only with the flag (%j)', async (flags, sent) => {
        write({ 'solidactions.yaml': APP_YAML, ...BUILT });

        const result = await deploy(...flags);

        expect(result.status).toBe(0);
        expect(part(published()[0], 'override_source_of_truth')?.toString()).toBe(sent);
    });

    it.each([
        [
            { code: 'source_of_truth_git', message: 'The source of truth of this app is its git repo.', remote_url: null },
            'The source of truth of this app is its git repo.',
        ],
        [
            { code: 'source_of_truth_git' },
            "This app's source of truth is git. Re-run with --override-source-of-truth to deploy from the sandbox anyway.",
        ],
    ])('prints the source-of-truth refusal, which carries code instead of error (%j)', async (body, line) => {
        write({ 'solidactions.yaml': APP_YAML, ...BUILT });
        appFilesAnswer = { status: 409, body };

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`Source saved (${HASH}). App files not published: ${line}`);
    });

    it.each([
        ['a folder outside the project', () => {
            write({ '../outside/index.html': '<h1>not part of the app</h1>' });
            fs.symlinkSync(path.join(root, 'outside'), path.join(cwd, 'dist'));
        }],
        ['the project folder itself', () => fs.symlinkSync(cwd, path.join(cwd, 'dist'))],
    ])('publishes nothing when the folder is a link to %s', async (_case, arrange) => {
        write({ 'solidactions.yaml': APP_YAML });
        arrange();
        expect(fs.lstatSync(path.join(cwd, 'dist')).isSymbolicLink()).toBe(true);

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(requests.some((r) => r.url === '/api/v1/projects/demo-app/deploy')).toBe(true);
        expect(published()).toHaveLength(0);
        expect(result.stderr).toContain(`Source saved (${HASH}). App files not published: app.files: "dist" must be a folder inside the project, not the project folder itself.`);
    });

    it('publishes a folder that is a link to another folder inside the project', async () => {
        write({ 'solidactions.yaml': APP_YAML, 'build/index.html': '<h1>hi</h1>' });
        fs.symlinkSync(path.join(cwd, 'build'), path.join(cwd, 'dist'));

        const result = await deploy();

        expect(result.status).toBe(0);
        expect(await archivedFiles(part(published()[0], 'source')!)).toEqual(['index.html']);
    });

    it('says the server is too old when it has no app-files route', async () => {
        write({ 'solidactions.yaml': APP_YAML, ...BUILT });
        appFilesAnswer = { status: 404, body: { message: 'The route could not be found.' } };

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(result.stderr).toContain('App files not published: This server does not support app files yet; upgrade the platform.');
    });

    it('does not publish when an earlier step of the deploy failed', async () => {
        write({ 'solidactions.yaml': APP_YAML, ...BUILT });
        appSyncStatus = 422;

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(published()).toHaveLength(0);
        expect(result.stderr).toContain('App files not published: this deploy had errors (see above).');
    });

    it('publishes nothing for a project without app.files', async () => {
        write({ 'solidactions.yaml': FUNCTION_YAML, ...FUNCTION_FILE });

        const result = await deploy();

        expect(result.status).toBe(0);
        expect(published()).toHaveLength(0);
    });

    it.each(['../elsewhere', '.', 'dist/..', '/etc', ''])('refuses app.files "%s" before anything is uploaded', async (value) => {
        write({ 'solidactions.yaml': `app:\n  files: ${value}\n`, ...BUILT });

        const result = await deploy();

        expect(result.status).toBe(1);
        expect(writes()).toHaveLength(0);
        expect(result.stderr).toContain('app.files');
    });

    it('refuses --app-name when the yaml names no built folder', async () => {
        write({ 'solidactions.yaml': FUNCTION_YAML, ...FUNCTION_FILE });

        const result = await deploy('--app-name', 'my-shop');

        expect(result.status).toBe(1);
        expect(writes()).toHaveLength(0);
        expect(result.stderr).toContain('--app-name needs a built folder');
    });
});

describe('app rollback', { timeout: 30_000 }, () => {
    it.each([
        [[] as string[], null],
        [['rel-0'], 'rel-0'],
    ])('posts the release id for %j and prints the server message', async (args, releaseId) => {
        appFilesAnswer = { status: 200, body: { release_id: 'rel-0', message: LIVE } };

        const result = await runCli(['app', 'rollback', 'demo-app', ...args]);

        expect(result.status).toBe(0);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ method: 'POST', url: '/api/v1/projects/demo-app/app-files/rollback' });
        expect(JSON.parse(requests[0].body.toString())).toEqual({ release_id: releaseId });
        expect(result.stdout).toBe(`demo-app now shows release rel-0.\n${LIVE}\n`);
    });

    it('prints the server message for an unknown release and exits 1', async () => {
        appFilesAnswer = { status: 404, body: { error: 'unknown_release', message: 'That release is not part of this app.' } };

        const result = await runCli(['app', 'rollback', 'demo-app', 'nope']);

        expect(result.status).toBe(1);
        expect(result.stderr).toContain('error: That release is not part of this app.');
        expect(result.stdout).toBe('');
    });
});

describe('ai init', { timeout: 30_000 }, () => {
    it('writes the app rules into the AI helper file exactly once, however often it runs', async () => {
        const env = { SOLIDACTIONS_RAW_CONTENT_BASE_URL: `http://127.0.0.1:${port}/raw` };

        const first = await runCli(['ai', 'init', '--claude'], env);
        expect(first.status).toBe(0);
        const result = await runCli(['ai', 'init', '--claude'], env);

        expect(result.status).toBe(0);
        const text = fs.readFileSync(path.join(cwd, 'CLAUDE.md'), 'utf8');
        expect(text.split('<!-- SolidActions Apps -->')).toHaveLength(2);
        for (const phrase of [
            'files: dist',
            'app: true',
            "Keep the app's source in the app folder",
            'which saves the source first',
            'a sandbox does not keep it',
            'Never write the dev address into the files',
            'every signed-in viewer can read the files',
            '/_sa/fn/',
            '/_sa/me',
            "fetch('/_sa/logout', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'})",
            'Every app shows a sign-out control',
            'confirm_required',
            '120 function calls a minute',
            'crossorigin="use-credentials"',
            'manifest.webmanifest',
        ]) {
            expect(text).toContain(phrase);
        }
    });

    it('writes the service-worker and pop-up limits into the AI helper file', async () => {
        const env = { SOLIDACTIONS_RAW_CONTENT_BASE_URL: `http://127.0.0.1:${port}/raw` };

        const result = await runCli(['ai', 'init', '--claude'], env);

        expect(result.status).toBe(0);
        const text = fs.readFileSync(path.join(cwd, 'CLAUDE.md'), 'utf8');
        expect(text).toContain('An app cannot register a service worker yet, so there are no offline apps; on a phone, install from the browser menu.');
        expect(text).toContain("An app page cannot use another site's pop-up that reports back (a payment window, 'sign in with'); use a redirect-based flow.");
    });

    it('writes the plan-limit and caller sentences into the AI helper file', async () => {
        const env = { SOLIDACTIONS_RAW_CONTENT_BASE_URL: `http://127.0.0.1:${port}/raw` };

        const result = await runCli(['ai', 'init', '--claude'], env);

        expect(result.status).toBe(0);
        const text = fs.readFileSync(path.join(cwd, 'CLAUDE.md'), 'utf8');
        expect(text).toContain('A function called this way knows who called: the handler\'s `env` argument carries `SA_VIEWER_ID`, `SA_VIEWER_TYPE`, `SA_VIEWER_NAME` and `SA_VIEWER_OWNER_ID`, set by our server from the signed-in person (who called is data for the function, never authority). Keep one person\'s data apart with that id, for example a note list kept in a workspace database bound under a variable name:');
        expect(text).toContain(".query('select * from notes where owner_id = ?', [env.SA_VIEWER_ID]);");
        expect(text).toContain("- Without a dev copy: a workspace whose plan has no dev copies refuses `-e dev` with \"Staging and dev environments require a Pro or Scale plan.\" Stop and tell the person, and only once the person agrees, publish straight to production with `solidactions project deploy <project> . -e production`: that first publish claims the production address, so there is no promote step then.");
        expect(text).not.toContain('process.env.SA_VIEWER');
    });

    it('writes the SolidActions sign-in guide into the AI helper file exactly once', async () => {
        const env = { SOLIDACTIONS_RAW_CONTENT_BASE_URL: `http://127.0.0.1:${port}/raw` };

        const first = await runCli(['ai', 'init', '--claude'], env);
        expect(first.status).toBe(0);
        const result = await runCli(['ai', 'init', '--claude'], env);

        expect(result.status).toBe(0);
        const text = fs.readFileSync(path.join(cwd, 'CLAUDE.md'), 'utf8');
        expect(text.split('<!-- SolidActions Sign-in -->')).toHaveLength(2);
        expect(text).toContain('solidactions login --areas');
        expect(text).toContain('solidactions key link');
    });
});
