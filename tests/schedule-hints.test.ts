import { describe, expect, it } from 'vitest';
import { formatScheduleHints, parseScheduleHints } from '../src/utils/schedule-hints';

const GOOD_HINT = {
    code: 'tight_schedule',
    workflow: 'nightly-digest',
    cron: '*/2 * * * *',
    runs_per_day: 720,
    message: 'nightly-digest runs about 720 times a day (*/2 * * * *).',
};

describe('parseScheduleHints', () => {
    it('maps a well-formed hint, renaming runs_per_day to runsPerDay', () => {
        expect(parseScheduleHints({ hints: [GOOD_HINT] })).toEqual([
            {
                code: 'tight_schedule',
                workflow: 'nightly-digest',
                cron: '*/2 * * * *',
                runsPerDay: 720,
                message: 'nightly-digest runs about 720 times a day (*/2 * * * *).',
            },
        ]);
    });

    it('keeps the good entry and drops the malformed one', () => {
        const body = {
            hints: [
                GOOD_HINT,
                { code: 'tight_schedule', workflow: '', cron: '*/2 * * * *', runs_per_day: 720, message: 'blank workflow' },
            ],
        };
        const parsed = parseScheduleHints(body);
        expect(parsed).toHaveLength(1);
        expect(parsed[0].workflow).toBe('nightly-digest');
    });

    it('drops an entry with an unknown code', () => {
        const body = { hints: [{ ...GOOD_HINT, code: 'slow_schedule' }] };
        expect(parseScheduleHints(body)).toEqual([]);
    });

    it.each([
        ['missing hints', {}],
        ['null hints', { hints: null }],
        ['string hints', { hints: 'tight_schedule' }],
        ['object hints', { hints: { code: 'tight_schedule' } }],
        ['empty hints', { hints: [] }],
    ])('returns [] when %s', (_label, body) => {
        expect(parseScheduleHints(body)).toEqual([]);
    });

    it.each([[null], [undefined], ['hints']])('returns [] for a non-object body %j', (body) => {
        expect(parseScheduleHints(body)).toEqual([]);
    });

    it('never throws on hostile input', () => {
        const hostile = [
            null,
            undefined,
            'hints',
            42,
            { hints: [null, 'nope', 7, { code: 'tight_schedule' }] },
        ];
        for (const body of hostile) {
            expect(() => parseScheduleHints(body)).not.toThrow();
        }
        expect(parseScheduleHints({ hints: [null, 'nope', 7] })).toEqual([]);
    });

    it.each([[Number.NaN], [Number.POSITIVE_INFINITY], [-1]])('drops a hint whose runs_per_day is %j', (runsPerDay) => {
        expect(parseScheduleHints({ hints: [{ ...GOOD_HINT, runs_per_day: runsPerDay }] })).toEqual([]);
    });

    it('drops a hint with a blank cron', () => {
        expect(parseScheduleHints({ hints: [{ ...GOOD_HINT, cron: '' }] })).toEqual([]);
    });

    it('drops a hint with a blank message', () => {
        expect(parseScheduleHints({ hints: [{ ...GOOD_HINT, message: '' }] })).toEqual([]);
    });

    it('drops a hint with a string runs_per_day', () => {
        expect(parseScheduleHints({ hints: [{ ...GOOD_HINT, runs_per_day: '720' }] })).toEqual([]);
    });
});

describe('formatScheduleHints', () => {
    it('returns [] when there are no hints', () => {
        expect(formatScheduleHints([])).toEqual([]);
    });

    it('prints the exact header line then the message indented two spaces', () => {
        expect(
            formatScheduleHints([
                {
                    code: 'tight_schedule',
                    workflow: 'nightly-digest',
                    cron: '*/2 * * * *',
                    runsPerDay: 720,
                    message: 'nightly-digest runs about 720 times a day (*/2 * * * *).',
                },
            ]),
        ).toEqual([
            'Heads-up: a schedule runs more than 4 times an hour. This is only a note; nothing was refused or changed.',
            '  nightly-digest runs about 720 times a day (*/2 * * * *).',
        ]);
    });

    it('prints one header and one line per hint for two hints', () => {
        const lines = formatScheduleHints([
            { code: 'tight_schedule', workflow: 'first', cron: '*/2 * * * *', runsPerDay: 720, message: 'first runs hot.' },
            { code: 'tight_schedule', workflow: 'second', cron: '*/5 * * * *', runsPerDay: 288, message: 'second runs hot.' },
        ]);
        expect(lines).toHaveLength(3);
        expect(lines[0]).toContain('Heads-up:');
        expect(lines[1]).toBe('  first runs hot.');
        expect(lines[2]).toBe('  second runs hot.');
    });

    it('collapses line breaks and tabs in the message to one space and trims nothing else', () => {
        const lines = formatScheduleHints([
            {
                code: 'tight_schedule',
                workflow: 'nightly-digest',
                cron: '*/2 * * * *',
                runsPerDay: 720,
                message: 'first line\nsecond\tline padded ',
            },
        ]);
        expect(lines).toHaveLength(2);
        expect(lines[1]).toBe('  first line second line padded ');
        expect(lines[1]).not.toContain('\n');
        expect(lines[1]).not.toContain('\t');
    });

    it('never prints escape or control bytes from workflow or cron', () => {
        const lines = formatScheduleHints([
            {
                code: 'tight_schedule',
                workflow: 'nightly-\u001bdigest',
                cron: '*/2 * * * *\u0000',
                runsPerDay: 720,
                message: 'clean message.',
            },
        ]);
        expect(lines).toHaveLength(2);
        for (const line of lines) {
            expect(line).not.toContain('\u001b');
            expect(line).not.toContain('\u0000');
        }
    });

    it('strips control bytes and escape sequences from the printed message', () => {
        const lines = formatScheduleHints([
            {
                code: 'tight_schedule',
                workflow: 'nightly-digest',
                cron: '*/2 * * * *',
                runsPerDay: 720,
                message: 'nightly-digest runs hot: \u001b[31mred\u0000 gone \u0007bell',
            },
        ]);
        expect(lines).toHaveLength(2);
        expect(lines[1]).toBe('  nightly-digest runs hot: [31mred gone bell');
        expect(lines[1]).not.toContain('\u001b');
    });
});
