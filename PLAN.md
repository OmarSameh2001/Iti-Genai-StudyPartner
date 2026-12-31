# Study Partner: project plan (vanilla HTML, CSS and JavaScript)

A local study app. You create subjects, upload their material, and it gives you quizzes and study tasks. Everything runs on your machine.

It is written in plain HTML, CSS and JavaScript: no framework, no TypeScript, no build step. There is no backend of our own; the page stores its data in the browser and calls Ollama directly.

## What it does

You register and log in first; every other page is hidden until you do. Each user sees only their own subjects.

1. **Subjects**: create, rename and delete (for example "Networks" or "Databases").
2. **Material**: upload PDF, TXT or MD files to a subject, list them, delete them.
3. **Ask**: chat about a subject and get answers with the source file and page.
4. **Quizzes**: pick a subject, topic (optional), difficulty and number of questions. Multiple choice, true/false and short answer.
5. **Tasks**: practical exercises such as "explain X in your own words" or "solve this problem", with a checklist for judging the answer.
6. **Progress**: score history and weak topics. New quizzes lean towards weak topics.

A subject with no material still works: quizzes and tasks come from the model's own knowledge and are labelled **"Not from your material"**. A small model makes more mistakes this way.

## Stack

| Part | Choice | Why |
|---|---|---|
| App | HTML, CSS, JavaScript (ES modules) | Runs as written, nothing to compile |
| Serving | Any static file server on `localhost` | ES modules don't load from a double-clicked file |
| LLM runtime | Ollama at `http://localhost:11434` | Already installed; accepts requests from `localhost` pages by default |
| Chat model | `qwen3.5-256k:0.8b` | The user's choice: a small local model. Requests turn thinking off |
| Embeddings | `nomic-embed-text` | Small; needs `ollama pull nomic-embed-text` |
| App data and files | IndexedDB | Built into the browser, holds records and uploaded files |
| Vector search | Cosine similarity in JavaScript | Fast enough for one person's study material |
| PDF text | PDF.js, copied into `vendor/` | No CDN, so the app works offline |

If your material is in Arabic, use `bge-m3` for embeddings instead. Decide before uploading: changing the embedding model means re-indexing every file.

**What browser-only storage means:** your subjects live in one browser on one address. Clearing site data deletes them, and another browser or port starts empty.

## How it works

```
Upload  -> extract text per page -> split into chunks -> embed -> store in IndexedDB
Ask     -> embed question -> top 5 chunks in this subject -> model answers from them
Quiz    -> pick chunks (weak topics first) -> one question per chunk -> validate -> save
Grade   -> choice questions: compared in code; short answers: model compares with the model answer
Delete  -> remove chunks, saved questions, attempts, tasks, records and the file
```

Working rules for building it (models, chunking, safety, colours, testing) are in [CLAUDE.md](CLAUDE.md).

## Data

**IndexedDB** database `study-partner`

| Store | Fields |
|---|---|
| `users` | id, username (unique), passwordHash, salt, createdAt |
| `subjects` | id, userId, name, createdAt |
| `documents` | id, subjectId, filename, pages, status (`uploaded`, `processing`, `ready`, `failed`), embedModel, error (why indexing failed), createdAt |
| `files` | id (same as the document), blob |
| `chunks` | id, subjectId, documentId, page, text, vector |
| `quizzes` | id, subjectId, difficulty, createdAt |
| `questions` | id, subjectId, quizId, documentId and chunkId (empty if not from material), position, type, topic, prompt, options, answer, explanation |
| `attempts` | id, subjectId, questionId, userAnswer, score, feedback, createdAt |
| `tasks` | id, subjectId, documentId, topic, instructions, checklist, answer, status, createdAt |

Questions and tasks are saved as each one is made, and a task's answer is saved as it is typed. Checklist ticks are not saved.

**localStorage** holds the logged-in user's id, the Ollama settings and the theme choice.

## Screens

One `index.html` with hash routing. Only `#/login` and `#/register` are open; any other address sends a logged-out visitor to `#/login`, then back after logging in. The header shows whether the AI is ready, the username, the Settings and log out buttons, and the theme switch.

| Address | Shows |
|---|---|
| `#/register` | Create an account |
| `#/login` | Log in |
| `#/` | Subjects with progress |
| `#/subjects/<id>/<tab>` | Tabs: Material, Ask, Quiz, Tasks, Progress |
| `#/quizzes/<id>` | Taking and reviewing a quiz |

## Files

```
index.html
css/theme.css       colour tokens
css/styles.css      layout and components
js/app.js           router
js/db.js            IndexedDB access
js/auth.js          register, log in, log out, current user
js/ollama.js        health check, chat and embedding calls
js/ingest.js        extract, chunk, embed
js/ask.js           search the subject and answer with sources
js/quiz.js          quiz generation and grading
js/tasks.js         task generation
js/logic.js         pure functions: chunking, search, validation, weak topics
js/ui.js            small DOM helpers: fields, dialogs, notices
js/theme.js         applies the saved theme before first paint
js/views/           one file per screen or tab
vendor/pdfjs/       PDF.js
demo/               sample study files
tests/              see Testing
```

## Look and theme

Follows [iti.gov.eg](https://iti.gov.eg/home): its red, slate and blue colours, Roboto and Momo Trust Display fonts, pill buttons and rounded cards. It has light and dark modes, following the system setting, with a manual switch (System, Light, Dark). The values are in [css/theme.css](css/theme.css).

## Testing

| Layer | Tool | Covers |
|---|---|---|
| Logic | `node:test` with `node:assert` | Chunking, search, file checks, password rules, question validation, grading, weak topics |
| Browser | Playwright (`@playwright/test`, Chromium) | Storage and the login gate, plus: create a subject, upload, ask, take a quiz, complete a task, delete and leave nothing behind |

```
tests/unit/*.test.js   node:test
tests/e2e/*.spec.js    Playwright, in light and dark
tests/fixtures/        small sample files and a fake Ollama server
tests/static-server.js serves the app (npm run serve)
```

Fake replies can't test the quality of answers and questions, so that is checked by hand with the real model.

## Schedule

Two days: the basics first with no AI, then everything AI. Each step ends with something you can try, and with tests for what it added.

### Day 1: basics, no AI (30 December 2026)

No Ollama or embeddings today.

| # | Build | Done when |
|---|---|---|
| 1 | Setup: folders, IndexedDB database, test tools | The page opens from `localhost` and both test commands run |
| 2 | Layout and theme switch using the palette | Both modes look right |
| 3 | Login gate: register, log in, log out, hidden pages | Logged out, no other page or link shows; a wrong password is refused; login survives a reload |
| 4 | Subjects: list, add, rename, delete | Changes survive a reload; another user does not see them |
| 5 | Material: upload, list and delete PDF, TXT and MD files | Files are stored; wrong type or over 20 MB is rejected; deleting removes the file and its record |

Uploaded files show as **Not indexed yet**. Day 1 creates only the `users`, `subjects`, `documents` and `files` stores, and the subject page has only the Material tab.

### Day 2: AI (31 December 2026)

| # | Build | Done when |
|---|---|---|
| 6 | Ollama client, health check, fake Ollama for tests | The app says whether Ollama and both models are available |
| 7 | Indexing: extract, chunk, embed, store; index Day 1 uploads too | A PDF shows as ready; deleting it leaves no chunks behind |
| 8 | Ask | Answers cite file and page, and say "not in your material" when true |
| 9 | Quizzes | 5 valid questions generated, taken and graded |
| 10 | Tasks | Tasks generated, answered and marked done |
| 11 | Progress | Weak topics shown and used by the next quiz |
| 12 | Polish | Loading and error states, README, demo material |

Steps 1 to 9 are a complete project on their own. If Day 2 runs short, drop from the bottom.

## Risks

| Risk | Handling |
|---|---|
| The login gate is not real security | It only hides pages; anyone using the browser can read the data in developer tools. Real protection needs a server |
| Forgotten password | No reset without a server; say so on the register page |
| Small model returns broken or wrong questions | JSON schema output, validation, one retry, one question per call, show the source |
| Short-answer grading is unreliable | Show the model answer and let you override the score |
| Generation is slow on a GTX 1650 | Show questions as each one finishes |
| Scanned PDFs have no text | Indexing fails with a clear message; OCR is out of scope |
| Browser storage gets cleared | Ask the browser for persistent storage; keep the original files |
| Closing the tab stops indexing or generation | Warn before leaving; unfinished files can be indexed again |

## Not in the first version

Server-side accounts, password reset, cloud deployment, OCR, images or audio, spaced repetition, export and import of data.
