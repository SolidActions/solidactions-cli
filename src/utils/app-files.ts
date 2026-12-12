import fs from 'fs';
import path from 'path';
import axios from 'axios';
import chalk from 'chalk';
import FormData from 'form-data';
import type { Config } from './config';
import type { SolidActionsConfig } from './env';
import { authFailedLine, getApiHeaders } from './api';
import { err, out } from './output';
import { sourceOfTruthRefusal } from './source-of-truth';
import { createDeployArchiveLocation } from './source-provenance';
import { createTarArchive } from './tar-archive';

/** The built folder `app.files` names, or undefined when the yaml names none. */
export function appFilesFolder(config: SolidActionsConfig | null): string | undefined {
    const files = config?.app?.files;
    return typeof files === 'string' && files.trim() !== '' ? files : undefined;
}

/** Why `app.files` cannot be used; null when it is absent or fine. */
export function appFilesProblem(app: unknown): string | null {
    if (app === null || typeof app !== 'object' || !('files' in app)) return null;
    const files = (app as { files: unknown }).files;
    if (typeof files !== 'string' || files.trim() === '') {
        return 'app.files: name the built folder, for example files: dist';
    }
    // The folder is published to everyone who may open the app, so it must never
    // be the whole project or anything outside it.
    const normal = path.normalize(files);
    if (path.isAbsolute(files) || normal === '.' || normal === `.${path.sep}` || normal === '..' || normal.startsWith(`..${path.sep}`)) {
        return outsideProject(files);
    }
    return null;
}

function outsideProject(files: string): string {
    return `app.files: "${files}" must be a folder inside the project, not the project folder itself.`;
}

/** False when a link makes the folder the project itself, or something outside it. */
function resolvesInsideProject(sourceDir: string, folderPath: string): boolean {
    if (!fs.existsSync(folderPath)) return true;
    const relative = path.relative(fs.realpathSync(sourceDir), fs.realpathSync(folderPath));
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function appFilesUrl(config: Config, projectSlug: string): string {
    return new URL(`${config.host}/api/v1/projects/${encodeURIComponent(projectSlug)}/app-files`).toString();
}

/** One line saying why an app-files request failed. */
export function appFilesFailure(config: Config, error: any): string {
    const status: number | undefined = error.response?.status;
    if (status === undefined) return error.message;
    if (status === 401) return authFailedLine(config.host);
    const message = error.response.data?.message;
    return typeof message === 'string' && message !== '' ? message : `HTTP ${status}`;
}

/**
 * The files of the built folder, as relative `/` paths. The server refuses dot
 * names and links, so they are left out here (and a stray `.env` is never sent).
 */
function listAppFiles(folderPath: string): { files: string[]; skipped: string[] } {
    const files: string[] = [];
    const skipped: string[] = [];
    if (!fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) return { files, skipped };

    const walk = (relDir: string): void => {
        for (const entry of fs.readdirSync(path.join(folderPath, relDir), { withFileTypes: true })) {
            const rel = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
            if (entry.name.startsWith('.') || entry.isSymbolicLink()) skipped.push(rel);
            else if (entry.isDirectory()) walk(rel);
            else if (entry.isFile()) files.push(rel);
        }
    };
    walk('');

    return { files: files.sort(), skipped: skipped.sort() };
}

async function packAppFiles(folderPath: string, files: string[], archivePath: string): Promise<void> {
    const archive = await createTarArchive({ gzip: true, gzipOptions: { level: 9 } });
    const output = fs.createWriteStream(archivePath);
    const written = new Promise<void>((resolve, reject) => {
        output.on('close', () => resolve());
        output.on('error', reject);
        archive.on('error', reject);
    });
    archive.pipe(output);
    for (const rel of files) archive.file(path.join(folderPath, rel), { name: rel });
    await Promise.all([archive.finalize(), written]);
}

/** The last step of a deploy. Prints its own result; false when nothing was published. */
export async function publishAppFiles(input: {
    config: Config;
    projectSlug: string;
    sourceDir: string;
    folder: string;
    sourceHash: string | null;
    appName?: string;
    overrideSourceOfTruth?: boolean;
}): Promise<boolean> {
    const saved = `Source saved (${input.sourceHash ?? 'hash not reported'}).`;
    let location: ReturnType<typeof createDeployArchiveLocation> | null = null;
    try {
        const folderPath = path.join(input.sourceDir, input.folder);
        if (!resolvesInsideProject(input.sourceDir, folderPath)) {
            err(`${saved} App files not published: ${outsideProject(input.folder)}`, chalk.red);
            return false;
        }
        const { files, skipped } = listAppFiles(folderPath);
        if (files.length === 0) {
            out(`${saved} No app files published: the folder "${input.folder}" was not found. Build the app, then run solidactions project deploy again.`, chalk.yellow);
            return false;
        }
        if (skipped.length > 0) {
            out(`Not published (dot files and links are never published): ${skipped.join(', ')}`, chalk.yellow);
        }

        location = createDeployArchiveLocation();
        await packAppFiles(folderPath, files, location.archivePath);
        const form = new FormData();
        form.append('source', fs.createReadStream(location.archivePath), { filename: 'app-files.tar.gz' });
        if (input.sourceHash !== null) form.append('source_hash', input.sourceHash);
        if (input.appName !== undefined) form.append('app_name', input.appName);
        // The server gates this publish like the source upload, so the flag travels with both.
        if (input.overrideSourceOfTruth === true) form.append('override_source_of_truth', '1');

        const { data } = await axios.post(appFilesUrl(input.config, input.projectSlug), form, {
            headers: { ...form.getHeaders(), ...getApiHeaders(input.config) },
            maxContentLength: Infinity,
            maxBodyLength: Infinity,
        });
        if (typeof data?.release_id === 'string') {
            out(`Release ${data.release_id}. To go back: solidactions app rollback ${input.projectSlug}`, chalk.gray);
        }
        // The server's sentence is the last line of the deploy.
        out(typeof data?.message === 'string' ? data.message : 'App files published.', data?.source_saved === false ? chalk.yellow : chalk.green);
        return true;
    } catch (error: any) {
        // The source-of-truth gate answers with `code`, not `error`; read it as the deploy upload does.
        const refusal = sourceOfTruthRefusal(error.response?.status, error.response?.data);
        // A 404 with no error code is a server without the route.
        const reason = refusal ?? (error.response?.status === 404 && typeof error.response.data?.error !== 'string'
            ? 'This server does not support app files yet; upgrade the platform.'
            : appFilesFailure(input.config, error));
        err(`${saved} App files not published: ${reason}`, chalk.red);
        return false;
    } finally {
        location?.cleanup();
    }
}
