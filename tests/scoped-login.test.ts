import { describe, expect, it } from 'vitest';
import {
    AREAS, ScopedLoginError, buildScopedLoginRequest, deviceCodeHints, keyLinkUrl, narrowedScope,
    parseAllowWorkspaces, parseAreas, parseSessionLength, settingsText,
} from '../src/utils/scoped-login';

describe('parseAreas', () => {
    it('defaults a bare area to read and keeps canonical order', () => {
        expect(parseAreas('docs,env:edit')).toEqual([
            { area: 'env', level: 'edit' },
            { area: 'docs', level: 'read' },
        ]);
    });
    it('accepts case and spaces around pieces, and the same area twice at the same level', () => {
        expect(parseAreas(' Docs:READ , docs:read ')).toEqual([{ area: 'docs', level: 'read' }]);
    });
    it.each(['', ' , ', 'docs,,env', 'apps', 'docs:write', 'docs:edit,docs:read', 'docs:read:edit'])('refuses %j with one line', (text) => {
        let message = '';
        try { parseAreas(text); } catch (e) { expect(e).toBeInstanceOf(ScopedLoginError); message = (e as Error).message; }
        expect(message).not.toBe('');
        expect(message).not.toContain('\n');
    });
    it('names the areas in the refusal', () => {
        expect(() => parseAreas('apps')).toThrow(/deploy, runs, env, crews, docs, databases/);
    });
});

describe('parseAllowWorkspaces', () => {
    it('takes ids and slugs', () => {
        expect(parseAllowWorkspaces('acme,01JB-test.2')).toEqual({ refs: ['acme', '01JB-test.2'], all: false });
    });
    it('takes all', () => {
        expect(parseAllowWorkspaces('ALL')).toEqual({ refs: [], all: true });
    });
    it.each(['all,acme', 'Acme Inc', "O'Brien", 'a,b,,', 'café', 'a~b', 'x'.repeat(65), '', 'a,b,c,d,e,f,g,h,i,j,k'])('refuses %j', (text) => {
        expect(() => parseAllowWorkspaces(text)).toThrow(ScopedLoginError);
    });
    it('tells a person with a name to use the id or slug, and strips control characters from the echo', () => {
        try { parseAllowWorkspaces('Acme\u001b[2J Inc'); throw new Error('no refusal'); } catch (e) {
            const message = (e as Error).message;
            expect(message).toMatch(/id or slug/);
            expect(message).toMatch(/solidactions workspace list/);
            expect(message).not.toContain('\u001b');
        }
    });
});

describe('parseSessionLength', () => {
    it('maps the four lengths', () => {
        expect(['1h', '1d', '7d', '30d'].map(parseSessionLength)).toEqual([3600, 86400, 604800, 2592000]);
    });
    it.each(['90d', '1y', '2h', '', '3600'])('refuses %j and names the four', (text) => {
        expect(() => parseSessionLength(text)).toThrow(/1h, 1d, 7d, 30d/);
    });
});

describe('buildScopedLoginRequest', () => {
    it('is undefined when no flag was given', () => {
        expect(buildScopedLoginRequest({})).toBeUndefined();
    });
    it('builds from the three flags', () => {
        expect(buildScopedLoginRequest({ areas: 'docs:edit', allowWorkspaces: 'acme', expires: '1d' })).toEqual({
            areas: [{ area: 'docs', level: 'edit' }],
            workspaces: { refs: ['acme'], all: false },
            sessionSeconds: 86400,
        });
    });
    it('an empty flag value is a refusal, not "not given"', () => {
        expect(() => buildScopedLoginRequest({ areas: '' })).toThrow(ScopedLoginError);
    });
});

describe('settingsText, narrowedScope, deviceCodeHints', () => {
    it('writes areas then workspaces, joined by ~', () => {
        const request = buildScopedLoginRequest({ areas: 'env:edit,docs', allowWorkspaces: 'acme,beta' })!;
        expect(settingsText(request)).toBe('env-e~docs-r~w-acme~w-beta');
        expect(narrowedScope(request.areas)).toBe('env:read env:edit docs:read workspace:read');
    });
    it('writes w-all', () => {
        expect(settingsText(buildScopedLoginRequest({ allowWorkspaces: 'all' })!)).toBe('w-all');
    });
    it('a session length alone sends only session_seconds', () => {
        expect(deviceCodeHints(buildScopedLoginRequest({ expires: '7d' })!)).toEqual({ session_seconds: 604800 });
    });
    it('sends both hints together', () => {
        expect(deviceCodeHints(buildScopedLoginRequest({ areas: 'runs', expires: '1h' })!)).toEqual({ settings: 'runs-r', session_seconds: 3600 });
    });
});

// Invariants 1 and 2: the text and the scope come from one request, and nothing the server
// would drop gets through. Deterministic: a seeded generator, no Math.random.
function generator(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
    };
}

describe('sweep: generated requests', () => {
    const SAFE = /^[A-Za-z0-9._~-]{1,512}$/;
    const validRefs = ['acme', 'ok.1', 'a_b', '01JB-test', 'x'.repeat(64), 'w2'];
    const badRefs = ['Acme Inc', "o'b", 'a;b', 'é', 'a~b', 'x'.repeat(65), 'a b', ''];
    const badAreas = ['apps', 'tools', 'docs:write', 'docs:read:edit', ''];

    function build(next: () => number, spoil: boolean) {
        const chosen = AREAS.filter(() => next() < 0.5);
        const areaPieces = chosen.map((area) => `${area}${['', ':read', ':edit'][Math.floor(next() * 3)]}`);
        const refs = validRefs.filter(() => next() < 0.4);
        if (spoil) {
            if (next() < 0.5) areaPieces.push(badAreas[Math.floor(next() * badAreas.length)]);
            else refs.push(badRefs[Math.floor(next() * badRefs.length)]);
        }
        return {
            areas: areaPieces.length > 0 ? areaPieces.join(',') : undefined,
            allowWorkspaces: refs.length > 0 ? refs.join(',') : undefined,
            expires: '1h',
        };
    }

    it('every well-formed request is accepted, safe, and its text matches its scope', () => {
        const next = generator(12345);
        let mixed = 0;
        for (let i = 0; i < 2000; i++) {
            const flags = build(next, false);
            const request = buildScopedLoginRequest(flags)!;   // expires is always given, so never undefined
            const text = settingsText(request) as string | undefined;
            const levels = new Set(request.areas.map((a) => a.level));
            if (levels.size === 2) mixed++;
            if (text === undefined) continue;
            expect(text).toMatch(SAFE);
            const scope = narrowedScope(request.areas).split(' ');
            expect(scope[scope.length - 1]).toBe('workspace:read');
            for (const piece of text.split('~').filter((p) => !p.startsWith('w-'))) {
                const [area, flag] = piece.split('-');
                expect(scope).toContain(`${area}:read`);
                expect(scope.includes(`${area}:edit`)).toBe(flag === 'e');
            }
            expect(scope.filter((s) => s.endsWith(':edit')).length).toBe(request.areas.filter((a) => a.level === 'edit').length);
            expect(scope.filter((s) => s.endsWith(':read') && s !== 'workspace:read').length).toBe(request.areas.length);
            // Airtight: every scope token is either the fixed workspace:read or one the
            // request's areas produce, so an appended non-area scope (env:reveal,
            // connections:request, a coarse deploy) fails the sweep.
            expect(scope.every((s) => s === 'workspace:read' || request.areas.some((a) => s === `${a.area}:read` || (a.level === 'edit' && s === `${a.area}:edit`)))).toBe(true);
        }
        // Each generated request picks about 3 of 6 areas with a fair level coin, so most of the
        // ~1,750 requests with two or more areas mix levels; 100 is far below that.
        expect(mixed).toBeGreaterThan(100);
    });

    it('a request with one spoiled piece is refused with a ScopedLoginError, never sent on', () => {
        const next = generator(777);
        let refused = 0;
        for (let i = 0; i < 2000; i++) {
            const flags = build(next, true);
            try {
                buildScopedLoginRequest(flags);
            } catch (e) {
                expect(e).toBeInstanceOf(ScopedLoginError);
                refused++;
            }
        }
        // Every spoiled piece is in the refused sets above, so every request is refused.
        expect(refused).toBe(2000);
    });

    it('a mixed read and edit request keeps each area at its own level, and one area at two levels is refused', () => {
        const request = buildScopedLoginRequest({ areas: 'docs:edit,env:read,runs' })!;
        expect(settingsText(request)).toBe('runs-r~env-r~docs-e');
        expect(narrowedScope(request.areas)).toBe('runs:read env:read docs:read docs:edit workspace:read');
        expect(() => buildScopedLoginRequest({ areas: 'docs:edit,docs:read' })).toThrow(ScopedLoginError);
    });
});

describe('keyLinkUrl', () => {
    it('is the plain page with nothing asked', () => {
        expect(keyLinkUrl('https://app.example.test', {})).toBe('https://app.example.test/settings/api-keys');
    });
    it('builds ?new= from areas, workspaces, expiry and name', () => {
        expect(keyLinkUrl('https://app.example.test', { areas: 'docs:edit,env', allowWorkspaces: 'acme', expires: '90d', name: 'CI deploy key' }))
            .toBe('https://app.example.test/settings/api-keys?new=env-r~docs-e~w-acme~exp-90d~n-CI_deploy_key');
    });
    it('refuses the login-only lengths and an unsafe name', () => {
        expect(() => keyLinkUrl('https://h.test', { expires: '1h' })).toThrow(/30d, 90d, 1y/);
        expect(() => keyLinkUrl('https://h.test', { name: 'a~b' })).toThrow(ScopedLoginError);
        expect(() => keyLinkUrl('https://h.test', { name: 'x'.repeat(41) })).toThrow(ScopedLoginError);
    });
    it('refuses a joined text over 512 even when the areas and workspaces alone fit', () => {
        const refs = Array.from({ length: 7 }, (_, i) => String(i).repeat(64)).join(',');   // 7 x 66 + 6 = 468
        expect(() => keyLinkUrl('https://h.test', { allowWorkspaces: refs })).not.toThrow();
        expect(() => keyLinkUrl('https://h.test', { allowWorkspaces: refs, expires: '90d' })).not.toThrow();   // 476
        expect(() => keyLinkUrl('https://h.test', { allowWorkspaces: refs, expires: '90d', name: 'x'.repeat(40) })).toThrow(/too long/);   // 519
    });
});
