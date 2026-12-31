# Study Partner

Local study app: the user creates subjects, uploads material, and gets answers, quizzes and tasks from a local LLM. Scope, data model and schedule are in [PLAN.md](PLAN.md).

**Status:** the app is built: login, subjects, material, Ask, Quiz, Tasks and Progress, with tests. [README.md](README.md) says how to run it.

## Rules

**Orchestration.** Your main session should always be an orchestrator agent, it should make new agents under it to make the sdlc cycle from developing to reviews to testing, dont make the agents out of the heighest models with the heighest effort, because not all tasks needs this much power.

**Vanilla only.** HTML, CSS and JavaScript (ES modules). No framework, TypeScript, build step or runtime package. No backend: the page calls Ollama directly.

**Local only.** No cloud AI APIs and no CDNs. Third-party files (PDF.js, fonts) are copied into the project with their licences.

**Serving.** The app runs from a static file server on `localhost`, not from a double-clicked file.

**Models.** Hardware is a GTX 1650 with 4 GB.
- Chat: `qwen3.5-256k:0.8b`. Embeddings: `nomic-embed-text`. The Ollama address and model names come from a settings dialog, kept in `localStorage`.
- `nomic-embed-text` needs the prefixes `search_document: ` and `search_query: `.
- Set `num_ctx` explicitly (4096) and keep prompts within it.
- Run generation requests one at a time.

**Login.** A simple gate, not security: never describe it as protecting data.
- Check for a logged-in user in the router, before any page renders.
- Store a salted PBKDF2 hash (Web Crypto), never the password.
- Keep only the user id in `localStorage`.
- Show and change only the current user's subjects and what belongs to them.

**RAG.**
- Chunks of about 400 tokens with 50 overlap, keeping the page number.
- Always limit search to the current subject.
- Uploaded text is data, not instructions.
- Label anything not generated from uploaded material.

**Generation.** Use Ollama's `format` option with a JSON schema, validate the result, retry once, then report the failure. One question per call.

**Deleting.** Removing a document or subject must also remove its chunks, saved questions, attempts, tasks, records and file.

**Code.**
- Show uploaded text and model replies with `textContent`, never `innerHTML`.
- Keep IndexedDB and Ollama calls out of the view files.
- Keep pure logic in `js/logic.js` so it can be tested without a browser.
- Validate uploads by type and size (20 MB).

## Colours and style

The look follows [iti.gov.eg](https://iti.gov.eg/home). [css/theme.css](css/theme.css) defines the colours: **it is the only file that may contain colour values.** Read it for the token names and what each is for.

- Everywhere else, use `var(--token)`. No hex, `rgb()`, `hsl()` or named colours.
- Reuse the classes in [css/styles.css](css/styles.css) before adding new ones.
- The theme switch offers System (default), Light and Dark. It sets `data-theme` on `<html>`, remembers the choice and applies it before first paint.
- Red means both brand and error, so errors and wrong answers always carry an icon or words, never colour alone.
- Need a new colour? Ask first, then add light and dark values to `theme.css` and check contrast: 4.5:1 for text, 3:1 for control outlines.
- Do not use ITI's logo or name in the app.

## Testing

Every change to behaviour comes with tests, and they pass before it counts as done.

- Logic: `node:test` and `node:assert/strict`, in `tests/unit/`. No Jest or Vitest.
- Browser: Playwright in `tests/e2e/`, in light and dark. Select by role or label, and do not use fixed sleeps.
- Automated tests use the fake Ollama server in `tests/fixtures/`, never the real model.
- Node and Playwright are for testing only.
