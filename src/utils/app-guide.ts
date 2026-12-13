export const APP_GUIDE_MARKER = 'SolidActions Apps';

/** The rules for apps at their own address, written into the project's AI helper file. */
export const APP_GUIDE = `## SolidActions apps at their own address

What a person can say to their AI: "Build me a SolidActions app that does <what you want>, and publish it with SolidActions."

An app is a folder of ordinary files (an \`index.html\` and whatever it needs). SolidActions serves it at its own address, behind SolidActions' own sign-in (there is no sign-in screen to build). The page reaches data only by calling the functions of its own project.

### Rules

1. Keep the app's source in the app folder.
2. Build into the folder named in \`solidactions.yaml\`, and switch on each function the page calls (off by default):

\`\`\`yaml
app:
  files: dist
functions:
  - id: list-orders
    name: List orders
    file: functions/list-orders.ts
    app: true
\`\`\`

3. Always publish with \`solidactions project deploy <project> . -e dev\`, which saves the source first. The built files alone are not a copy of your work, and a sandbox does not keep it.
4. Always call relative addresses (\`/_sa/fn/<name>\`, \`/_sa/me\`, \`/_sa/logout\`) and build for the address root. Never write the dev address into the files: promote copies them unchanged to the production address.
5. Put no key in a file: every signed-in viewer can read the files.
- Without a dev copy: a workspace whose plan has no dev copies refuses \`-e dev\` with "Staging and dev environments require a Pro or Scale plan." Stop and tell the person, and only once the person agrees, publish straight to production with \`solidactions project deploy <project> . -e production\`: that first publish claims the production address, so there is no promote step then.

### What the page can call

\`\`\`js
const response = await fetch('/_sa/fn/list-orders', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ status: 'open' }), // always a JSON object; {} when there is no input
});
\`\`\`

- \`POST /_sa/fn/<name>\`: the function's own answer. A function called this way knows who called: the handler's \`env\` argument carries \`SA_VIEWER_ID\`, \`SA_VIEWER_TYPE\`, \`SA_VIEWER_NAME\` and \`SA_VIEWER_OWNER_ID\`, set by our server from the signed-in person (who called is data for the function, never authority). Keep one person's data apart with that id, for example a note list kept in a workspace database bound under a variable name:

\`\`\`js
export default {
  async fetch(request, env) {
    // The signed-in person, set by our server on the handler's env.
    const { rows } = await env.sa.database('NOTES_DB')
      .query('select * from notes where owner_id = ?', [env.SA_VIEWER_ID]);
    return Response.json({ notes: rows });
  },
};
\`\`\`

- \`GET /_sa/me\`: \`{"id","name"}\` of the signed-in person.
- Sign out of the app: \`fetch('/_sa/logout', {method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'})\`. Without that \`Content-Type\` it is refused with 415.
- Every app shows a sign-out control that does this: a person stays signed in for up to 7 days, also on a shared device.

To make the app installable on a phone, ship your own web manifest, \`manifest.webmanifest\`, with the app's \`name\`, 192 and 512 pixel \`icons\`, \`"display": "standalone"\`, and \`"/"\` as both \`start_url\` and \`scope\`. Link it from \`index.html\` as \`<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">\` (the files are behind sign-in, so without \`crossorigin\` the phone cannot read it).

### Test the published dev site

After \`solidactions project deploy <project> . -e dev\`, run \`solidactions app preview <project>\` (or \`projects_sandbox\` action \`preview_link\`). Open the link once, within 60 seconds, in a new browser context with nothing signed in. It opens the dev site as you: press the buttons, reload, and check what was saved. What you press runs the app's real functions on the dev copy's data; a warning names databases shared with production. The visit ends after 3 minutes without use or 10 minutes in all. If it says "Preview ended", ask for a new link and never sign in as the person instead. Use test records, follow the owner's instructions about what you may write, and report the release you tested and what you left behind. A function called this way gets \`SA_PREVIEW=1\`.

### The confirm answer

A function with \`confirm: true\` answers 409 \`{"error":"confirm_required","confirm_text":"..."}\` (\`confirm_text\` may be null). Show your own "are you sure", then send the same body again with \`"confirm": true\` added.

### Other answers

- 401 \`signed_out\`: reload the page to sign in again.
- 404 \`unknown_function\`: no such function, or its \`app\` switch is off.
- 400 \`invalid_input\`: the body is not a JSON object, or does not fit the function's input schema.
- 429 \`rate_limited\`: wait the \`Retry-After\` seconds.

### Limits

- 120 function calls a minute per person per app.
- A request body of at most 1 MiB.
- At most 200 files and 20 MiB, 5 MiB a file, with an \`index.html\` at the top. No file or folder starting with a dot, nothing under \`_sa/\`.
- Scripts must be files of the app (no inline \`<script>\`, no script from another site), and the page can \`fetch\` only its own address.
- An app cannot register a service worker yet, so there are no offline apps; on a phone, install from the browser menu.
- An app page cannot use another site's pop-up that reports back (a payment window, 'sign in with'); use a redirect-based flow.`;
