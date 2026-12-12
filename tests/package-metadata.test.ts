/**
 * Pins two package.json fields per PR #90's fix round:
 * - engines.node floor: patched tar 8 (`tar@8.1.7`, which clears the
 *   node-tar advisories) declares `"node": ">=22"` — a PRODUCTION
 *   dependency path (verified via `npm ls tar --omit=dev`). Node 20
 *   cannot take the patched tar, so the floor must be >=22 (Peter,
 *   cli#290: "Yes approved").
 * - version: publish.yml rewrites this from the release tag before packing
 *   (since 3e1c966), so the in-repo field is vestigial. It must not be
 *   "corrected" ad hoc to track the live published version.
 */
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

function readPackageJson(): Record<string, unknown> {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8');
    return JSON.parse(raw);
}

describe('package.json metadata', () => {
    it('requires Node >=22 (patched tar 8, a production dependency, needs it)', () => {
        const pkg = readPackageJson();
        expect((pkg.engines as Record<string, string>).node).toBe('>=22.0.0');
    });

    it('leaves the vestigial version field untouched by this PR (publish.yml rewrites it from the release tag)', () => {
        const pkg = readPackageJson();
        expect(pkg.version).toBe('1.33.0');
    });
});
