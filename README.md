# Study Partner

A study app that runs on your own computer. You make subjects, upload their material, and a small local model helps you study it:

- **Ask** questions and get answers from your files, with the file and page.
- **Quiz** yourself: multiple choice, true or false, and short answer.
- Practise with **Tasks**, each with a checklist for judging your answer.
- See your scores and weak topics under **Progress**.

It is plain HTML, CSS and JavaScript. There is no server of its own and no cloud service: the page stores its data in your browser and calls [Ollama](https://ollama.com) on the same computer.

## What you need

- A current Chrome or Edge. The tests run in Chromium only.
- [Ollama](https://ollama.com/download) 0.30.0 or newer, with two models (below).
- [Node.js](https://nodejs.org) 22 or newer, to serve the page and run the tests. Another static server can serve the page instead.

The app was built on a GTX 1650 with 4 GB of graphics memory.

## Get the models

```
ollama pull nomic-embed-text
ollama pull qwen3.5:0.8b
```

The app's default chat model is `qwen3.5-256k:0.8b`, a local copy of `qwen3.5:0.8b` with a larger default context. If you have that copy the app uses it; if not, it uses `qwen3.5:0.8b` by itself. The answers are equivalent, because the app always sends its own context size (`num_ctx` 4096).

## Start the app

In the project folder:

```
npm run serve
```

Then open <http://localhost:8000>. No `npm install` is needed for this. Stop the server with Ctrl+C.

If port 8000 is taken, choose another one: `PORT=8001 npm run serve`, or in PowerShell `$env:PORT=8001; npm run serve`. Each port has its own data, so keep using the same one.

Without Node, another static file server works too, for example `python -m http.server 8000 --bind localhost`. Opening `index.html` by double-clicking it does not work.

## First steps

1. **Create an account** (a username and a password of at least 8 characters), which also logs you in.
2. Check the badge in the header. **AI ready** means Ollama and both models were found. If it says something else, see [Troubleshooting](#troubleshooting).
3. **Add subject**, for example "Networks", and open it.
4. Under **Material**, upload PDF, TXT or MD files (up to 20 MB each). Indexing starts by itself; wait until the file shows **Ready**.
5. Try **Ask**, then **Quiz** (**Make quiz**, then **Take the quiz**), then **Tasks** (**Create**).

The first answer after starting can take a minute or more while Ollama loads the model. Later ones are faster. Only one request runs at a time.

### Try it with the demo files

The [demo](demo/) folder has two short study files. Make one subject for each and upload [networks.md](demo/networks.md) to one and [databases.md](demo/databases.md) to the other.

In the Networks subject, on the Ask tab:

- "How many usable host addresses does a /24 network have?" is covered.
- "What are the steps of the TCP three-way handshake?" is covered.
- "How does a VPN encrypt traffic?" is not covered, so the expected reply is "This is not in your material." A small model does not always manage this.

A subject with no material still gives quizzes and tasks. They come from the model's own knowledge, are marked **Not from your material**, and are more often wrong. Ask needs at least one indexed file.

## Run the tests

```
npm install
npx playwright install chromium
npm test
```

`npm test` runs the logic tests (`npm run test:unit`) and then the browser tests (`npm run test:e2e`) in light and dark. They use a fake Ollama server, so they need neither Ollama nor a model. By default they use ports 4174 and 5174.

## Where your data is, and how to lose it

Accounts, subjects, files, quizzes, tasks and scores are stored in this browser (IndexedDB database `study-partner`), for the address you opened. Settings, the theme and who is logged in are in `localStorage`. Nothing is uploaded anywhere.

- Clearing site data deletes everything.
- Another browser, another browser profile, another port, or `127.0.0.1` instead of `localhost` starts empty.
- A private window forgets everything when you close it.
- The app asks the browser to keep its data when disk space runs low, but the browser may refuse.

There is no export or backup, so keep your original files.

## Limits

- **Logging in is not security.** It only hides pages. Anyone using this browser can read the stored data with developer tools.
- **No password reset.** A forgotten password cannot be recovered.
- **No OCR.** Scanned PDFs and pictures of text cannot be read. TXT and MD files must be UTF-8 (or UTF-16 with a byte order mark).
- **A small model makes mistakes**, in answers, questions and grading. Check against the source shown. You can change the score of a short answer yourself.
- Keep the tab open while files are being indexed or quizzes and tasks are being made.

## Chinese, Japanese and Korean PDFs

Some Chinese, Japanese and Korean PDFs need the character tables in `vendor/pdfjs/cmaps/`, which are left out of git, so without them their text is missing or the file fails to index. To restore them from the `pdfjs-dist` 6.5.438 package, run this in the project folder and then index the file (delete it and upload it again if it already shows Ready):

```
npm pack pdfjs-dist@6.5.438
tar -xzf pdfjs-dist-6.5.438.tgz -C vendor/pdfjs --strip-components=1 package/cmaps
```

You can delete the downloaded `.tgz` file afterwards.

## Troubleshooting

| What you see | What to do |
|---|---|
| The page stays on "Loading…" | Open it through a server on `localhost`, not by double-clicking the file |
| "Ollama not reachable", or "Ollama is not reachable at …" | Start Ollama (the desktop app, or `ollama serve`), and check the address in **Settings** with **Check connection** |
| "Chat model missing", "Embedding model missing", "AI models missing", or "The model "…" is not installed" | Run the commands under [Get the models](#get-the-models), or enter an installed model in **Settings**. |
| "Enter an address on this computer, such as http://localhost:11434." | Only an Ollama on this computer is accepted |
| "Ollama reported an error: …", "The connection to Ollama was lost", "The reply from Ollama was cut off" | Try again. If it repeats, restart Ollama |
| "The model did not give a usable answer after two tries" | Try again, or choose another chat model in **Settings** |
| "No text could be read from this PDF" | It is probably scanned. If it is Chinese, Japanese or Korean, see the section above |
| "This PDF is protected by a password" | Upload a copy without the password |
| "This file is not UTF-8 text" | Save it as UTF-8 and upload it again |
| "Needs indexing again", or Ask says the files were indexed with a different embedding model | Press **Index again**, or set the previous embedding model in **Settings** |
| "Browser storage is full" | Delete some files, or free disk space |
| "Wrong username or password." but you are sure of them | Check you are on the same browser, address and port as when you made the account |

## More

[PLAN.md](PLAN.md) describes the scope and the data model. [CLAUDE.md](CLAUDE.md) has the rules for working on the code. PDF.js and the fonts are copied into the project with their licences.
