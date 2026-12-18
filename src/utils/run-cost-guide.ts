export const RUN_COST_GUIDE_MARKER = 'SolidActions Run Cost';

/** What a run costs and how to wait or react without polling. `ai init` writes it into the AI helper file. */
export const RUN_COST_GUIDE = `## Cost, schedules and waiting

Every workflow run costs credits: a base charge for each run a trigger starts (currently $0.002), plus the seconds the code is actually running, even when the run finds nothing to do and exits at once. A run that wakes from a sleep or a message is the same run and is not charged the base again. A run that is waiting costs nothing while it waits: \`SolidActions.sleep()\` and \`SolidActions.recv()\` end the sandbox until the time or the message comes.

A \`*/2\` schedule is 720 runs a day, about $1.44 a day in base charges alone (about $43 a month), almost all of them doing nothing.

Choose by what you are waiting for:

- A time in the future: \`SolidActions.sleep()\` inside one run, or \`SolidActions.recv()\` with a timeout when the wait can be cancelled or moved (it answers \`null\` when the timeout passes).
- A change in an app: start the run from the app function that made the change with \`env.sa.workflows.start()\`, and add a slow hourly or daily schedule as a safety sweep only if you need one.
- A schedule is for a job that is truly periodic, such as a nightly report. Never poll faster than every 15 minutes.

When a schedule fires more than 4 times an hour, \`solidactions project deploy\` and \`solidactions schedule set\` print a one-line heads-up with how many runs a day it makes. The heads-up never blocks or changes the deploy or the schedule.`;
