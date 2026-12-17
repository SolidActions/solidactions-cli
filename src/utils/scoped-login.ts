import { plainText } from './connect-link';
import { displayHost } from './host-display';

export const AREAS = ['deploy', 'runs', 'env', 'crews', 'docs', 'databases'] as const;
export type Area = (typeof AREAS)[number];
export type Level = 'read' | 'edit';
export interface AreaRequest { area: Area; level: Level }
export interface AllowWorkspaces { refs: string[]; all: boolean }
export interface ScopedLoginRequest {
    areas: AreaRequest[];
    workspaces: AllowWorkspaces;
    sessionSeconds?: number;
}

export class ScopedLoginError extends Error {}

export const SESSION_LENGTHS: Readonly<Record<string, number>> = { '1h': 3600, '1d': 86400, '7d': 604800, '30d': 2592000 };
export const KEY_EXPIRIES = ['30d', '90d', '1y'] as const;

const WORKSPACE_REF = /^[A-Za-z0-9._-]{1,64}$/;
const KEY_NAME = /^[A-Za-z0-9 ._-]{1,40}$/;
const MAX_WORKSPACES = 10;
const MAX_SETTINGS_LENGTH = 512;

/** A bad value, shown back: control characters removed, cut at 40 characters. */
function shown(value: string): string {
    const clean = plainText(value).replace(/\s+/g, ' ');
    return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
}

export function parseAreas(text: string): AreaRequest[] {
    const pieces = text.split(',').map((p) => p.trim());
    if (pieces.some((p) => p === '')) {
        throw new ScopedLoginError(`--areas needs at least one area, for example --areas docs:edit,env. Areas: ${AREAS.join(', ')}.`);
    }
    const chosen = new Map<Area, Level>();
    for (const piece of pieces) {
        const parts = piece.split(':');
        const name = parts[0].toLowerCase();
        const levelWord = (parts[1] ?? 'read').toLowerCase();
        if (parts.length > 2 || !(AREAS as readonly string[]).includes(name)) {
            throw new ScopedLoginError(`"${shown(piece)}" is not an area. Areas: ${AREAS.join(', ')}; add :read or :edit (read is the default).`);
        }
        if (levelWord !== 'read' && levelWord !== 'edit') {
            throw new ScopedLoginError(`"${shown(piece)}" has no such level. Use :read or :edit (read is the default).`);
        }
        const previous = chosen.get(name as Area);
        if (previous !== undefined && previous !== levelWord) {
            throw new ScopedLoginError(`${name} is named twice with different levels. Name it once, as ${name}:read or ${name}:edit.`);
        }
        chosen.set(name as Area, levelWord);
    }
    return AREAS.filter((area) => chosen.has(area)).map((area) => ({ area, level: chosen.get(area) as Level }));
}

export function parseAllowWorkspaces(text: string): AllowWorkspaces {
    const refs = text.split(',').map((r) => r.trim());
    if (refs.length === 0 || refs.some((r) => r === '')) {
        throw new ScopedLoginError('--allow-workspaces needs workspace ids or slugs separated by commas, or all.');
    }
    const hasAll = refs.some((r) => r.toLowerCase() === 'all');
    if (hasAll) {
        if (refs.length > 1) {
            throw new ScopedLoginError('--allow-workspaces all cannot be combined with named workspaces. Use all alone, or name the workspaces.');
        }
        return { refs: [], all: true };
    }
    for (const ref of refs) {
        if (!WORKSPACE_REF.test(ref)) {
            throw new ScopedLoginError(`The workspace "${shown(ref)}" cannot go in a sign-in request. Use its id or slug (letters, digits, dot, dash and underscore only); \`solidactions workspace list\` shows them.`);
        }
    }
    const unique = [...new Set(refs)];
    if (unique.length > MAX_WORKSPACES) {
        throw new ScopedLoginError(`--allow-workspaces takes at most ${MAX_WORKSPACES} workspaces; use all, or sign in again for the rest.`);
    }
    return { refs: unique, all: false };
}

export function parseSessionLength(text: string): number {
    const seconds = Object.prototype.hasOwnProperty.call(SESSION_LENGTHS, text) ? SESSION_LENGTHS[text] : undefined;
    if (seconds === undefined) {
        throw new ScopedLoginError(`"${shown(text)}" is not a session length. Use one of: ${Object.keys(SESSION_LENGTHS).join(', ')}.`);
    }
    return seconds;
}

export function buildScopedLoginRequest(flags: { areas?: string; allowWorkspaces?: string; expires?: string }): ScopedLoginRequest | undefined {
    if (flags.areas === undefined && flags.allowWorkspaces === undefined && flags.expires === undefined) {
        return undefined;
    }
    const request: ScopedLoginRequest = {
        areas: flags.areas === undefined ? [] : parseAreas(flags.areas),
        workspaces: flags.allowWorkspaces === undefined ? { refs: [], all: false } : parseAllowWorkspaces(flags.allowWorkspaces),
    };
    if (flags.expires !== undefined) {
        request.sessionSeconds = parseSessionLength(flags.expires);
    }
    settingsText(request);   // fail now on an over-long text, before any prompt or request
    return request;
}

export function settingsText(request: ScopedLoginRequest): string | undefined {
    const pieces = request.areas.map((a) => `${a.area}-${a.level === 'edit' ? 'e' : 'r'}`);
    if (request.workspaces.all) {
        pieces.push('w-all');
    } else {
        pieces.push(...request.workspaces.refs.map((ref) => `w-${ref}`));
    }
    if (pieces.length === 0) {
        return undefined;
    }
    const text = pieces.join('~');
    if (text.length > MAX_SETTINGS_LENGTH) {
        throw new ScopedLoginError('That request is too long to send. Name fewer workspaces.');
    }
    return text;
}

export function narrowedScope(areas: AreaRequest[]): string {
    const scopes: string[] = [];
    for (const { area, level } of areas) {
        scopes.push(`${area}:read`);
        if (level === 'edit') {
            scopes.push(`${area}:edit`);
        }
    }
    scopes.push('workspace:read');
    return scopes.join(' ');
}

export function deviceCodeHints(request: ScopedLoginRequest): { settings?: string; session_seconds?: number } {
    const hints: { settings?: string; session_seconds?: number } = {};
    const settings = settingsText(request);
    if (settings !== undefined) hints.settings = settings;
    if (request.sessionSeconds !== undefined) hints.session_seconds = request.sessionSeconds;
    return hints;
}

const LENGTH_WORDS: Record<number, string> = { 3600: '1 hour', 86400: '1 day', 604800: '7 days', 2592000: '30 days' };

export function describeScopedLogin(request: ScopedLoginRequest): string[] {
    const parts: string[] = [];
    if (request.areas.length > 0) {
        parts.push(request.areas.map((a) => `${a.area} (${a.level === 'edit' ? 'read and edit' : 'read'})`).join(', '));
    }
    if (request.workspaces.all) parts.push('workspaces: all');
    else if (request.workspaces.refs.length > 0) parts.push(`workspaces: ${request.workspaces.refs.join(', ')}`);
    if (request.sessionSeconds !== undefined) parts.push(`session: ${LENGTH_WORDS[request.sessionSeconds]}`);
    return [
        `Asking for: ${parts.join('; ')}.`,
        'The sign-in page opens with these chosen. You can still change them or deny before approving.',
    ];
}

export function keyLinkUrl(host: string, spec: { areas?: string; allowWorkspaces?: string; expires?: string; name?: string }): string {
    const base = `${displayHost(host)}/settings/api-keys`;
    const request = buildScopedLoginRequest({ areas: spec.areas, allowWorkspaces: spec.allowWorkspaces });
    const pieces: string[] = [];
    const text = request ? settingsText(request) : undefined;
    if (text !== undefined) pieces.push(text);
    if (spec.expires !== undefined) {
        if (!(KEY_EXPIRIES as readonly string[]).includes(spec.expires)) {
            throw new ScopedLoginError(`"${shown(spec.expires)}" is not a key length. Use one of: ${KEY_EXPIRIES.join(', ')}.`);
        }
        pieces.push(`exp-${spec.expires}`);
    }
    if (spec.name !== undefined) {
        if (!KEY_NAME.test(spec.name.trim())) {
            throw new ScopedLoginError(`"${shown(spec.name)}" is not a key name. Use up to 40 letters, digits, spaces, dots, dashes or underscores.`);
        }
        pieces.push(`n-${spec.name.trim().replace(/ /g, '_')}`);
    }
    if (pieces.length === 0) {
        return base;
    }
    const joined = pieces.join('~');
    if (joined.length > MAX_SETTINGS_LENGTH) {   // the app ignores a longer text and opens the page blank
        throw new ScopedLoginError('That request is too long for a key link. Name fewer workspaces or a shorter name.');
    }
    return `${base}?new=${encodeURIComponent(joined)}`;
}
