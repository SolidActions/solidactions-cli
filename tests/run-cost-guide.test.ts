/**
 * The run-cost guide agents read (cli#308, Task 3): `RUN_COST_GUIDE` teaches that every
 * run costs credits, that waiting is free, and how to choose between sleep(), recv(),
 * env.sa.workflows.start() and a schedule. `ai init` writes it into the AI helper file.
 *
 * No mocks, stubs or fakes: reads the real exports, writes real marker blocks to a temp
 * file with the real `upsertMarkerSection`, and reads the real `src/commands/ai-init.ts`
 * source for the wiring row. No test strings contain control bytes.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { RUN_COST_GUIDE, RUN_COST_GUIDE_MARKER } from '../src/utils/run-cost-guide';
import { SIGN_IN_GUIDE, SIGN_IN_GUIDE_MARKER } from '../src/utils/sign-in-guide';
import { upsertMarkerSection } from '../src/utils/markers';

const AI_INIT_SOURCE = fs.readFileSync(path.resolve(__dirname, '../src/commands/ai-init.ts'), 'utf8');

let dir: string;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-run-cost-guide-'));
});

afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

function countOf(haystack: string, needle: string): number {
    return haystack.split(needle).length - 1;
}

describe('run-cost guide (cli#308)', () => {
    it('starts with the Cost, schedules and waiting heading and uses the frozen marker', () => {
        expect(RUN_COST_GUIDE_MARKER).toBe('SolidActions Run Cost');
        expect(RUN_COST_GUIDE.startsWith('## Cost, schedules and waiting')).toBe(true);
    });

    it('says every run costs credits, even one that finds nothing, and that a waiting run costs nothing', () => {
        expect(RUN_COST_GUIDE).toContain('Every workflow run costs credits');
        expect(RUN_COST_GUIDE).toContain('finds nothing to do');
        expect(RUN_COST_GUIDE).toContain('A run that is waiting costs nothing while it waits');
        expect(RUN_COST_GUIDE).toContain('$0.002');
        expect(RUN_COST_GUIDE).toContain('720 runs a day');
    });

    it('names sleep(), recv(), env.sa.workflows.start() and the 15-minute floor', () => {
        for (const phrase of [
            'SolidActions.sleep()',
            'SolidActions.recv()',
            'env.sa.workflows.start()',
            'Never poll faster than every 15 minutes',
        ]) {
            expect(RUN_COST_GUIDE).toContain(phrase);
        }
    });

    it('carries the three decision-rule bullets: a future time, a change in an app, a truly periodic job', () => {
        const bullets = RUN_COST_GUIDE.split('\n').filter((line) => line.startsWith('- '));
        expect(bullets).toHaveLength(3);
        expect(bullets[0]).toMatch(/^- A time in the future: .*SolidActions\.sleep\(\).*SolidActions\.recv\(\)/);
        expect(bullets[1]).toMatch(/^- A change in an app: .*env\.sa\.workflows\.start\(\)/);
        expect(bullets[2]).toMatch(/^- A schedule is for a job that is truly periodic/);
    });

    it('tells the agent the CLI prints a heads-up and that it never blocks a deploy or a schedule', () => {
        expect(RUN_COST_GUIDE).toContain('solidactions project deploy');
        expect(RUN_COST_GUIDE).toContain('solidactions schedule set');
        expect(RUN_COST_GUIDE).toContain('more than 4 times an hour');
        expect(RUN_COST_GUIDE).toContain('never blocks or changes');
    });

    it('has no control characters (newlines aside) and no key-shaped text', () => {
        // eslint-disable-next-line no-control-regex
        expect(/[\u0000-\u0009\u000b-\u001f\u007f]/.test(RUN_COST_GUIDE)).toBe(false);
        for (const forbidden of ['sk-', 'Bearer', 'solidactions_']) {
            expect(RUN_COST_GUIDE).not.toContain(forbidden);
        }
        expect(/[A-Za-z0-9_-]{32,}/.test(RUN_COST_GUIDE)).toBe(false);
    });

    it('upsertMarkerSection twice leaves exactly one run-cost block and the sign-in block untouched', () => {
        const target = path.join(dir, 'CLAUDE.md');
        upsertMarkerSection(target, SIGN_IN_GUIDE_MARKER, SIGN_IN_GUIDE);
        expect(fs.existsSync(target)).toBe(true);
        const signInOnly = fs.readFileSync(target, 'utf8');
        expect(countOf(signInOnly, `<!-- ${SIGN_IN_GUIDE_MARKER} -->`)).toBe(1);

        upsertMarkerSection(target, RUN_COST_GUIDE_MARKER, RUN_COST_GUIDE);
        upsertMarkerSection(target, RUN_COST_GUIDE_MARKER, RUN_COST_GUIDE);

        const written = fs.readFileSync(target, 'utf8');
        expect(countOf(written, `<!-- ${RUN_COST_GUIDE_MARKER} -->`)).toBe(1);
        expect(countOf(written, `<!-- /${RUN_COST_GUIDE_MARKER} -->`)).toBe(1);
        expect(countOf(written, RUN_COST_GUIDE)).toBe(1);
        expect(written.startsWith(signInOnly.trimEnd())).toBe(true);
        expect(countOf(written, `<!-- ${SIGN_IN_GUIDE_MARKER} -->`)).toBe(1);
        expect(countOf(written, SIGN_IN_GUIDE)).toBe(1);
    });

    it('ai init writes the block: ai-init.ts imports the guide and upserts it into the target file', () => {
        expect(AI_INIT_SOURCE).toContain(
            "import { RUN_COST_GUIDE, RUN_COST_GUIDE_MARKER } from '../utils/run-cost-guide';",
        );
        expect(AI_INIT_SOURCE).toContain('upsertMarkerSection(targetFile, RUN_COST_GUIDE_MARKER, RUN_COST_GUIDE);');
        // After the sign-in block, inside the same write sequence.
        expect(AI_INIT_SOURCE.indexOf('upsertMarkerSection(targetFile, RUN_COST_GUIDE_MARKER, RUN_COST_GUIDE);')).toBeGreaterThan(
            AI_INIT_SOURCE.indexOf('upsertMarkerSection(targetFile, SIGN_IN_GUIDE_MARKER, SIGN_IN_GUIDE);'),
        );
    });
});
