export const SIGN_IN_GUIDE_MARKER = 'SolidActions Sign-in';

/** How an agent signs the CLI in: scoped browser sign-in, or a key link for headless setups. */
export const SIGN_IN_GUIDE = `## Signing the CLI in

1. With a terminal and a person present: run \`solidactions login --areas <only what the task needs>\` (areas \`deploy\`, \`runs\`, \`env\`, \`crews\`, \`docs\`, \`databases\`, each \`:read\` by default or \`:edit\`). Add \`--allow-workspaces <id-or-slug>\` when one workspace is enough, and \`--expires 1h|1d|7d|30d\`. Show the person the address and code the command prints and wait; never ask them to paste a secret. When the shell has no terminal, add \`--global\` (or \`--local\`).
2. Use workspace ids or slugs, never names with spaces; \`solidactions workspace list\` shows them.
3. Ask for the least the task needs. The person can narrow any of it on the sign-in page, and widen the workspaces and the session length there. For another area, or edit, sign in again with that area.
4. For CI, headless machines or another integration: run \`solidactions key link --areas ... --expires 30d\` and hand the person the link it prints; the key is made in the browser and given to \`solidactions login --api-key\` or \`--stdin\`.
5. With the SolidActions MCP connected, ask for the link with \`connection_address(kind="key")\` (same settings text: \`docs-e~env-r~w-<workspace>\`).
6. Never put a key in a file, a command line you echo, or a chat.`;
