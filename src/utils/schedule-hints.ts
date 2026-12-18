import { plainText } from './connect-link';

export interface TightScheduleHint {
    code: 'tight_schedule';
    workflow: string;
    cron: string;
    runsPerDay: number;
    message: string;
}

const HEADER =
    'Heads-up: a schedule runs more than 4 times an hour. This is only a note; nothing was refused or changed.';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function asHint(entry: unknown): TightScheduleHint | undefined {
    if (!isRecord(entry)) {
        return undefined;
    }
    const code = entry['code'];
    const workflow = entry['workflow'];
    const cron = entry['cron'];
    const runsPerDay = entry['runs_per_day'];
    const message = entry['message'];
    if (code !== 'tight_schedule') {
        return undefined;
    }
    if (typeof workflow !== 'string' || workflow === '') {
        return undefined;
    }
    if (typeof cron !== 'string' || cron === '') {
        return undefined;
    }
    if (typeof message !== 'string' || message === '') {
        return undefined;
    }
    if (typeof runsPerDay !== 'number' || !Number.isFinite(runsPerDay) || runsPerDay < 0) {
        return undefined;
    }
    return { code: 'tight_schedule', workflow, cron, runsPerDay, message };
}

/** Reads the `hints` list of a project status answer. Returns only well-formed `tight_schedule` hints
 *  (code === 'tight_schedule', workflow/cron/message non-empty strings, runs_per_day a finite number >= 0);
 *  [] for a missing, non-list or empty `hints`, a non-object body, or null. Never throws. */
export function parseScheduleHints(body: unknown): TightScheduleHint[] {
    try {
        if (!isRecord(body)) {
            return [];
        }
        const hints = body['hints'];
        if (!Array.isArray(hints)) {
            return [];
        }
        const parsed: TightScheduleHint[] = [];
        for (const entry of hints) {
            const hint = asHint(entry);
            if (hint !== undefined) {
                parsed.push(hint);
            }
        }
        return parsed;
    } catch {
        return [];
    }
}

/** The lines to print, [] when there are no hints: a header line then one line per hint,
 *  `  <message>` with control characters removed (plainText) and line breaks
 *  and tabs collapsed to one space (nothing else trimmed). Plain text, no colour codes. */
export function formatScheduleHints(hints: TightScheduleHint[]): string[] {
    if (hints.length === 0) {
        return [];
    }
    return [HEADER, ...hints.map((hint) => `  ${plainText(hint.message).replace(/[\t\n]+/g, ' ')}`)];
}
