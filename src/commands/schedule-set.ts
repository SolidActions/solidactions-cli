import axios from 'axios';
import chalk from 'chalk';
import prompts from 'prompts';
import { authFailedLine, formatApiFailure, formatValidationError, getApiHeaders, requireConfigWithWorkspace } from '../utils/api';
import { resolveProjectSlug } from '../utils/project-ref';
import { formatScheduleHints, parseScheduleHints } from '../utils/schedule-hints';
import { isUsableProjectRef } from './project-view';

export interface ScheduleSetOptions {
    workflow?: string;
    input?: string;
    timezone?: string;
    yes?: boolean;
    paused?: boolean;
    env?: string;
}

export function buildSchedulePayload(
    cron: string,
    options: Pick<ScheduleSetOptions, 'workflow' | 'input' | 'timezone' | 'paused'>,
    inputData?: Record<string, any>,
): Record<string, any> {
    const payload: Record<string, any> = { cron };
    if (options.workflow) {
        payload.workflow = options.workflow;
    }
    if (inputData) {
        payload.input = inputData;
    }
    if (options.timezone) {
        payload.timezone = options.timezone;
    }
    if (options.paused) {
        payload.enabled = false;
    }
    return payload;
}

/** True when the user asked for a timezone the server did not apply (pre-item-5-App server). */
export function timezoneMismatch(requested: string | undefined, returned: string | undefined): boolean {
    return requested !== undefined && returned !== requested;
}

/**
 * Remediation text for a timezoneMismatch. `schedule delete` takes a numeric
 * <schedule-id>, not a workflow name — point at `schedule list` first to find it.
 */
export function timezoneMismatchRemedy(projectName: string): string {
    return `Your server may not support schedule timezones yet; update the server, or run 'solidactions schedule list ${projectName}' to find the schedule ID and remove it with: solidactions schedule delete ${projectName} <schedule-id>`;
}

/** The heads-up lines for the answer of the schedule POST: [] when it carries no well-formed hint. */
export function scheduleSetHintLines(answer: unknown): string[] {
    return formatScheduleHints(parseScheduleHints(answer));
}

export const EXISTING_SCHEDULE_CHOICES = [
    { title: 'Replace existing schedule', value: 'replace' },
    { title: 'Cancel', value: 'cancel' },
];

export async function scheduleSet(projectName: string, cron: string, options: ScheduleSetOptions) {
    const config = await requireConfigWithWorkspace();

    if (!isUsableProjectRef(projectName, options.env)) return;

    // Parse input JSON if provided
    let inputData: Record<string, any> | undefined;
    if (options.input) {
        try {
            inputData = JSON.parse(options.input);
        } catch {
            console.error(chalk.red('Invalid JSON input.'));
            process.exit(1);
        }
    }

    console.log(chalk.blue(`Setting schedule for project "${projectName}"...`));

    try {
        const projectSlug = await resolveProjectSlug(config, projectName, options.env);

        // Check for existing schedule on the same workflow
        if (!options.yes) {
            try {
                const listResponse = await axios.get(`${config.host}/api/v1/projects/${projectSlug}/schedules`, {
                    headers: getApiHeaders(config),
                });
                const schedules = listResponse.data.data || listResponse.data || [];
                const existing = schedules.find((s: any) => {
                    if (options.workflow) {
                        return s.workflow_name === options.workflow || s.workflow_slug === options.workflow;
                    }
                    return true; // No workflow specified — any existing schedule is a match
                });

                if (existing) {
                    const workflowName = existing.workflow_name || existing.workflow_slug || 'unknown';
                    console.log(chalk.yellow(`"${workflowName}" already has a schedule: ${existing.cron_expression}`));
                    const confirm = await prompts({
                        type: 'select',
                        name: 'action',
                        message: 'What would you like to do?',
                        choices: EXISTING_SCHEDULE_CHOICES,
                    });
                    if (confirm.action === 'cancel' || confirm.action === undefined) {
                        console.log(chalk.gray('Cancelled.'));
                        return;
                    }
                    // The API owns the one-schedule-per-workflow invariant and
                    // updates the existing row. Do not delete first: deletion
                    // loses YAML provenance and any persistent override state.
                }
            } catch {
                // If we can't check, proceed anyway
            }
        }

        const payload = buildSchedulePayload(cron, options, inputData);

        const response = await axios.post(`${config.host}/api/v1/projects/${projectSlug}/schedules`, payload, {
            headers: getApiHeaders(config, 'application/json'),
        });

        // Verify, don't trust: a server predating timezone support silently
        // strips the field, but the schedule is already persisted by this point —
        // it's live and running in the wrong timezone. Report the persisted fact
        // and the remedy, not a hypothetical.
        const returnedTz: string | undefined = response.data?.schedule?.timezone;
        if (timezoneMismatch(options.timezone, returnedTz)) {
            console.error(chalk.red(`A schedule was created but is running in ${returnedTz ?? 'UTC'} — not ${options.timezone} as requested.`));
            console.error(chalk.red(timezoneMismatchRemedy(projectName)));
            process.exit(1);
        }

        console.log(chalk.green(`Schedule set successfully!`));
        console.log(chalk.gray(`  Cron: ${cron}`));
        if (options.timezone) {
            console.log(chalk.gray(`  Timezone: ${options.timezone}`));
        }
        if (options.workflow) {
            console.log(chalk.gray(`  Workflow: ${options.workflow}`));
        }
        if (inputData) {
            console.log(chalk.gray(`  Input: ${JSON.stringify(inputData)}`));
        }
        if (options.paused) {
            console.log(chalk.gray('  Enabled: no (sticky override; survives redeploy)'));
        }

        const [hintHeader, ...hintMessages] = scheduleSetHintLines(response.data);
        if (hintHeader !== undefined) {
            console.log('');
            console.log(chalk.yellow(hintHeader));
            for (const line of hintMessages) {
                console.log(chalk.gray(line));
            }
        }
    } catch (error: any) {
        if (error.response) {
            if (error.response.status === 401) {
                console.error(chalk.red(authFailedLine(config.host)));
            } else if (error.response.status === 404) {
                console.error(chalk.red(`Project "${projectName}" not found.`));
            } else if (error.response.status === 422) {
                console.error(chalk.red('Validation error:'), formatValidationError(error.response.data));
            } else {
                console.error(chalk.red(formatApiFailure(error.response.status, error.response.data)));
            }
        } else {
            console.error(chalk.red('Connection failed:'), error.message);
        }
        process.exit(1);
    }
}
