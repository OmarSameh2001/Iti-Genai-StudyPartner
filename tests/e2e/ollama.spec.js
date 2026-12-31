import { expect, test } from "@playwright/test";
import { FAKE_OLLAMA_URL, FAKE_SETTINGS, NOT_FOUND_REPLY, useSettings } from "./helpers.js";

const SCHEMA = { type: "object", properties: { score: { type: "number" }, feedback: { type: "string" } } };

// Logged out, the app itself makes no requests to Ollama, so every one seen is the test's.
test.beforeEach(async ({ page }) => {
  await page.goto("/#/login");
});

/** Runs `body` in the page with `ollama` (the module) and `arg`. */
function run(page, body, arg) {
  return page.evaluate(
    async ([source, value]) => {
      const ollama = await import("/js/ollama.js");
      return new Function(`return (${source})`)()(ollama, value);
    },
    [body.toString(), arg],
  );
}

/** The bodies of the requests to one endpoint, in the order sent. */
function sentTo(page, path) {
  const bodies = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith(path)) bodies.push(request.postDataJSON());
  });
  return bodies;
}

/** The code and message an async call rejects with. */
function failure(page, call) {
  return run(
    page,
    async (ollama, source) => {
      try {
        await new Function(`return (${source})`)()(ollama);
      } catch (error) {
        return { name: error.name, code: error.code ?? null, message: error.message };
      }
      return null;
    },
    call.toString(),
  );
}

const ask = (ollama) => ollama.chat({ messages: [{ role: "user", content: "routers forward packets" }] });

/** Calls generateJson, resolving with the value or the error code. */
const generate = (ollama, schema) =>
  ollama
    .generateJson({
      system: "You grade answers.",
      prompt: "Grade this answer about routers.",
      schema,
      temperature: 0.2,
      validate: (value) => (typeof value.score === "number" ? null : "score is missing."),
    })
    .then(
      (value) => ({ value }),
      (error) => ({ code: error.code, message: error.message }),
    );

test("keeps the settings, and ignores bad stored values", async ({ page }) => {
  const results = await run(page, ({ getSettings, saveSettings, SETTINGS_KEY }) => {
    const read = (raw) => {
      localStorage.setItem(SETTINGS_KEY, raw);
      return getSettings();
    };
    localStorage.removeItem(SETTINGS_KEY);
    const missing = getSettings();
    const bad = [
      "not json",
      "null",
      "[1]",
      JSON.stringify({ baseUrl: "http://example.com:11434", chatModel: 5, embedModel: "  " }),
    ].map(read);
    const mixed = read(JSON.stringify({ baseUrl: "http://127.0.0.1:1234/", chatModel: " my-model ", embedModel: null }));
    saveSettings({ embedModel: "bge-m3" });
    return { missing, bad, mixed, saved: getSettings(), key: SETTINGS_KEY };
  });
  const defaults = {
    baseUrl: "http://localhost:11434",
    chatModel: "qwen3.5-256k:0.8b",
    embedModel: "nomic-embed-text",
  };
  expect(results.key).toBe("study-partner:settings");
  expect(results.missing).toEqual(defaults);
  for (const value of results.bad) expect(value).toEqual(defaults);
  expect(results.mixed).toEqual({ ...defaults, baseUrl: "http://127.0.0.1:1234", chatModel: "my-model" });
  expect(results.saved).toEqual({ ...results.mixed, embedModel: "bge-m3" });
  await page.reload();
  expect(await run(page, ({ getSettings }) => getSettings())).toEqual(results.saved);
});

test("health says what is reachable and available", async ({ page }) => {
  const check = (partial) =>
    run(page, ({ checkHealth, getSettings }, value) => checkHealth({ settings: { ...getSettings(), ...value } }), partial);
  expect(await check({})).toMatchObject({ reachable: true, chat: true, embed: true });
  expect(await check({ chatModel: "fake-chat:latest" })).toMatchObject({ reachable: true, chat: true, embed: true });
  expect(await check({ chatModel: "absent" })).toMatchObject({ reachable: true, chat: false, embed: true });
  expect(await check({ embedModel: "fake-embed:v9" })).toMatchObject({ reachable: true, chat: true, embed: false });
  expect(await check({ baseUrl: "http://localhost:1" })).toMatchObject({ reachable: false, chat: false, embed: false });
  await page.route("**/api/tags", (route) => route.fulfill({ status: 200, body: "<html>" }));
  expect(await check({})).toMatchObject({ reachable: false, chat: false, embed: false });
});

for (const [model, expected] of [
  ["nomic-embed-text", ["search_document: ", "search_query: "]],
  ["nomic-embed-text:latest", ["search_document: ", "search_query: "]],
  ["bge-m3", ["", ""]],
]) {
  test(`embedding with ${model} sends the right prefixes`, async ({ page }) => {
    await useSettings(page, { embedModel: model });
    const sent = sentTo(page, "/api/embed");
    const lengths = await run(page, async ({ embedDocuments, embedQuery }) => {
      const documents = await embedDocuments(["routers", "switches"]);
      const query = await embedQuery("cables");
      return [documents.length, documents[0].length, query.length];
    });
    expect(lengths).toEqual([2, 64, 64]);
    expect(sent).toEqual([
      { model, input: [`${expected[0]}routers`, `${expected[0]}switches`] },
      { model, input: [`${expected[1]}cables`] },
    ]);
  });
}

test("embedding refuses a wrong number or uneven length of vectors", async ({ page }) => {
  for (const embeddings of [[[1, 2]], [[1, 2], [1]], [[], []], null]) {
    await page.route("**/api/embed", (route) => route.fulfill({ json: { embeddings } }));
    const error = await failure(page, (ollama) => ollama.embedDocuments(["a", "b"]));
    expect(error.code, JSON.stringify(embeddings)).toBe("failed");
  }
});

test("chat streams pieces and resolves with the whole text", async ({ page }) => {
  const sent = sentTo(page, "/api/chat");
  const result = await run(page, async ({ chat }) => {
    const pieces = [];
    const text = await chat({
      messages: [{ role: "user", content: "routers forward packets" }],
      onToken: (piece) => pieces.push(piece),
    });
    return { text, pieces };
  });
  expect(result.pieces.length).toBeGreaterThan(1);
  expect(result.pieces.join("")).toBe(result.text);
  expect(result.text).toContain("routers");
  expect(result.text).toContain("[1]");
  expect(sent).toEqual([
    {
      model: "fake-chat",
      messages: [{ role: "user", content: "routers forward packets" }],
      stream: true,
      think: false,
      options: { num_ctx: 4096, num_predict: 700 },
    },
  ]);
  await useSettings(page, { chatModel: "fake-chat-not-found" });
  expect(await run(page, ({ chat }) => chat({ messages: [{ role: "user", content: "x" }] }))).toBe(NOT_FOUND_REPLY);
});

/** Makes fetch answer with these byte chunks, cut wherever the test says. */
async function streamInChunks(page, lines, cuts) {
  await page.evaluate(
    ([text, positions]) => {
      const bytes = new TextEncoder().encode(text);
      const at = positions.map((marker) =>
        typeof marker === "number" ? marker : new TextEncoder().encode(text.slice(0, text.indexOf(marker.in))).length + marker.plus,
      );
      const edges = [0, ...at, bytes.length];
      window.fetch = async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              for (let i = 1; i < edges.length; i += 1) controller.enqueue(bytes.slice(edges[i - 1], edges[i]));
              controller.close();
            },
          }),
        );
    },
    [lines, cuts],
  );
}

const line = (content, done = false) => `${JSON.stringify({ message: { content }, done })}\n`;

test("chat joins lines and multi-byte characters split across chunks", async ({ page }) => {
  // One cut inside a line, one inside the two bytes of é, one inside the four of 😀.
  await streamInChunks(page, line("café ") + line("😀 مرحبا") + line("", true), [
    5,
    { in: "é", plus: 1 },
    { in: "😀", plus: 2 },
  ]);
  const result = await run(page, async ({ chat }) => {
    const pieces = [];
    const text = await chat({ messages: [], onToken: (piece) => pieces.push(piece) });
    return { text, pieces };
  });
  expect(result).toEqual({ text: "café 😀 مرحبا", pieces: ["café ", "😀 مرحبا"] });
});

test("chat reports an error in the middle of the stream, and a cut-off reply", async ({ page }) => {
  await streamInChunks(page, `${line("Part")}${JSON.stringify({ error: "out of memory" })}\n`, []);
  const error = await failure(page, ask);
  expect(error).toMatchObject({ name: "OllamaError", code: "failed" });
  expect(error.message).toContain("out of memory");

  await streamInChunks(page, line("Part"), []);
  expect((await failure(page, ask)).message).toContain("cut off");

  await streamInChunks(page, "not json\n", []);
  expect((await failure(page, ask)).code).toBe("failed");
});

test("errors say what went wrong and what to do", async ({ page }) => {
  await useSettings(page, { chatModel: "absent", embedModel: "absent-embed" });
  const missing = await failure(page, ask);
  expect(missing.code).toBe("model-missing");
  expect(missing.message).toContain("ollama pull absent");
  expect(missing.message).toContain("choose another installed model in Settings");
  const missingEmbed = await failure(page, (ollama) => ollama.embedQuery("x"));
  expect(missingEmbed.code).toBe("model-missing");
  expect(missingEmbed.message).toContain("ollama pull absent-embed");

  await useSettings(page, { chatModel: "fake-chat-error", embedModel: "fake-embed-error" });
  expect((await failure(page, ask)).code).toBe("failed");
  expect((await failure(page, (ollama) => ollama.embedDocuments(["x"]))).code).toBe("failed");

  await useSettings(page, { baseUrl: "http://localhost:1" });
  const gone = await failure(page, ask);
  expect(gone.code).toBe("unreachable");
  expect(gone.message).toContain("Start Ollama");
});

const BIG = "qwen3.5-256k:0.8b";
const SMALL = "qwen3.5:0.8b";

/**
 * Answers /api/chat as an Ollama with only these models. Returns the bodies
 * sent; set `installed` to change what is there.
 */
async function chatWith(page, installed, { status = 404 } = {}) {
  const server = { installed, sent: [] };
  await page.route("**/api/chat", (route) => {
    const body = route.request().postDataJSON();
    server.sent.push(body);
    if (!server.installed.includes(body.model)) {
      const error = status === 404 ? `model '${body.model}' not found` : "out of memory";
      return route.fulfill({ status, json: { error } });
    }
    const message = { content: body.format ? '{"score": 1, "feedback": "ok"}' : `from ${body.model}` };
    const reply = { message, done: true, done_reason: "stop" };
    return body.stream
      ? route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify(reply)}\n` })
      : route.fulfill({ json: reply });
  });
  return server;
}

const modelsSent = (server) => server.sent.map((body) => body.model);

test("the default chat model is used when installed, with no second request", async ({ page }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, [BIG, SMALL]);
  expect(await run(page, ask)).toBe(`from ${BIG}`);
  expect(modelsSent(server)).toEqual([BIG]);
});

test("chat falls back to the normal model, and goes straight to it afterwards", async ({ page }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, [SMALL]);
  expect(await run(page, ask)).toBe(`from ${SMALL}`);
  expect(modelsSent(server)).toEqual([BIG, SMALL]);
  expect(server.sent[1]).toEqual({ ...server.sent[0], model: SMALL });
  expect(server.sent[1]).toMatchObject({ think: false, options: { num_ctx: 4096, num_predict: 700 } });
  expect(await run(page, ask)).toBe(`from ${SMALL}`);
  expect(await run(page, generate, SCHEMA)).toMatchObject({ value: { score: 1 } });
  expect(modelsSent(server).slice(2)).toEqual([SMALL, SMALL]);
  expect((await run(page, ({ getSettings }) => getSettings())).chatModel).toBe(BIG);
});

test("generateJson falls back to the normal model", async ({ page }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, [SMALL]);
  expect(await run(page, generate, SCHEMA)).toMatchObject({ value: { score: 1 } });
  expect(modelsSent(server)).toEqual([BIG, SMALL]);
  expect(server.sent[1]).toEqual({ ...server.sent[0], model: SMALL });
  expect(server.sent[1]).toMatchObject({ think: false, format: SCHEMA, options: { num_ctx: 4096 } });
});

test("the fallback is forgotten on saving settings, and when a check finds the model", async ({ page, context }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, [SMALL]);
  const askAgain = async () => {
    server.sent.length = 0;
    await run(page, ask);
    return modelsSent(server);
  };
  await askAgain();
  await run(page, ({ saveSettings }) => saveSettings({}));
  expect(await askAgain()).toEqual([BIG, SMALL]);

  // Saved in another tab.
  const other = await context.newPage();
  await other.goto("/#/login");
  await useSettings(other, { embedModel: "bge-m3" });
  await expect.poll(askAgain).toEqual([BIG, SMALL]);

  // The model gets installed, and a health check sees it.
  server.installed = [BIG, SMALL];
  expect(await askAgain()).toEqual([SMALL]);
  await page.route("**/api/tags", (route) => route.fulfill({ json: { models: [{ name: BIG }, { name: SMALL }] } }));
  await run(page, ({ checkHealth }) => checkHealth());
  expect(await askAgain()).toEqual([BIG]);
});

test("with neither model installed, the message gives the one command that works", async ({ page }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, []);
  const message = `The model "${BIG}" is not installed. Run \`ollama pull ${SMALL}\`, or choose another installed model in Settings.`;
  expect(await failure(page, ask)).toMatchObject({ code: "model-missing", message });
  expect(await run(page, generate, SCHEMA)).toEqual({ code: "model-missing", message });
  expect(modelsSent(server)).toEqual([BIG, SMALL, BIG, SMALL]);
});

test("another missing model is not replaced, and is told its own command", async ({ page }) => {
  await useSettings(page, { chatModel: "qwen3.5-256k:2b" });
  const server = await chatWith(page, [SMALL]);
  const error = await failure(page, ask);
  expect(error.message).toContain("Run `ollama pull qwen3.5-256k:2b`, or choose another installed model");
  expect(modelsSent(server)).toEqual(["qwen3.5-256k:2b"]);
});

test("another error does not fall back", async ({ page }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, [SMALL], { status: 500 });
  expect((await failure(page, ask)).code).toBe("failed");
  expect(await run(page, generate, SCHEMA)).toMatchObject({ code: "failed" });
  expect(modelsSent(server)).toEqual([BIG, BIG]);
});

test("an abort between the two requests stops the fallback", async ({ page }) => {
  await useSettings(page, { chatModel: BIG });
  const server = await chatWith(page, [SMALL]);
  const name = await run(page, async ({ chat }) => {
    const controller = new AbortController();
    const json = Response.prototype.json;
    // The abort arrives while the "not found" answer is being read.
    Response.prototype.json = async function () {
      const value = await json.call(this);
      controller.abort();
      return value;
    };
    return chat({ messages: [], signal: controller.signal }).catch((error) => error.name);
  });
  expect(name).toBe("AbortError");
  expect(modelsSent(server)).toEqual([BIG]);
});

test("health counts either model, and says which one is used", async ({ page }) => {
  let installed = [];
  await page.route("**/api/tags", (route) =>
    route.fulfill({ json: { models: [...installed, "fake-embed:latest"].map((name) => ({ name })) } }),
  );
  const check = (chatModel) =>
    run(page, ({ checkHealth, getSettings }, value) => checkHealth({ settings: { ...getSettings(), chatModel: value } }), chatModel);
  const found = (chat, chatModel) => ({ reachable: true, chat, embed: true, chatModel });
  installed = [BIG, SMALL];
  expect(await check(BIG)).toEqual(found(true, BIG));
  installed = [SMALL];
  expect(await check(BIG)).toEqual(found(true, SMALL));
  expect(await check("qwen3.5-256k:2b")).toEqual(found(false, "qwen3.5-256k:2b"));
  installed = [];
  expect(await check(BIG)).toEqual(found(false, BIG));
});

test("generateJson returns the checked value, sending the schema", async ({ page }) => {
  const sent = sentTo(page, "/api/chat");
  const result = await run(page, generate, SCHEMA);
  expect(result.value.score).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    stream: false,
    think: false,
    format: SCHEMA,
    options: { num_ctx: 4096, num_predict: 700, temperature: 0.2 },
    messages: [
      { role: "system", content: "You grade answers." },
      { role: "user", content: "Grade this answer about routers." },
    ],
  });
});

test("generateJson retries once and can succeed", async ({ page }) => {
  await useSettings(page, { chatModel: "fake-chat-broken-once" });
  const sent = sentTo(page, "/api/chat");
  const result = await run(page, generate, SCHEMA);
  expect(result.value.score).toBe(1);
  expect(sent).toHaveLength(2);
  expect(sent[1].messages.at(-1).content).toContain("previous reply was not usable: It was not valid JSON.");
});

test("generateJson fails after the second bad reply, naming the problem in the retry", async ({ page }) => {
  await useSettings(page, { chatModel: "fake-chat-broken" });
  const sent = sentTo(page, "/api/chat");
  expect(await run(page, generate, SCHEMA)).toMatchObject({ code: "bad-reply" });
  expect(sent).toHaveLength(2);

  // Valid JSON that the check refuses: a task where a grade is wanted.
  await useSettings(page, { chatModel: "fake-chat" });
  sent.length = 0;
  const result = await run(page, generate, { type: "object", properties: { checklist: { type: "array" } } });
  expect(result).toMatchObject({ code: "bad-reply" });
  expect(sent).toHaveLength(2);
  expect(sent[1].messages.at(-1).content).toContain("score is missing.");
});

test("chat never passes on the model's thinking", async ({ page }) => {
  const bodies = sentTo(page, "/api/chat");
  const lines = [
    { message: { content: "", thinking: "secret plan" }, done: false },
    { message: { content: "Routers", thinking: "more secret" }, done: false },
    { message: { content: "", thinking: "still secret" }, done: true, done_reason: "stop" },
  ];
  await page.route("**/api/chat", (route) =>
    route.fulfill({ contentType: "application/x-ndjson", body: lines.map((l) => `${JSON.stringify(l)}\n`).join("") }),
  );
  const result = await run(page, async ({ chat }) => {
    const pieces = [];
    const text = await chat({ messages: [], onToken: (piece) => pieces.push(piece) });
    return { text, pieces };
  });
  expect(result).toEqual({ text: "Routers", pieces: ["Routers"] });
  expect(bodies).toMatchObject([{ think: false, options: { num_ctx: 4096 } }]);
});

test("generateJson ignores thinking in the reply", async ({ page }) => {
  const bodies = sentTo(page, "/api/chat");
  const message = { content: JSON.stringify({ score: 1, feedback: "ok" }), thinking: "secret" };
  await page.route("**/api/chat", (route) => route.fulfill({ json: { message, done: true } }));
  expect(await run(page, generate, SCHEMA)).toEqual({ value: { score: 1, feedback: "ok" } });
  expect(bodies).toMatchObject([{ think: false, options: { num_ctx: 4096 } }]);
});

test("a reply cut off by the length limit: chat keeps the text", async ({ page }) => {
  const part = { message: { content: "Routers forward" }, done: true, done_reason: "length" };
  await page.route("**/api/chat", (route) =>
    route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify(part)}\n` }),
  );
  expect(await run(page, ({ chat }) => chat({ messages: [] }))).toBe("Routers forward");
});

test("a reply cut off by the length limit: generateJson asks for a shorter one", async ({ page }) => {
  const sent = sentTo(page, "/api/chat");
  let replies = 0;
  await page.route("**/api/chat", (route) => {
    replies += 1;
    const cut = { message: { content: '{"score": 1, "feedb' }, done: true, done_reason: "length" };
    const whole = { message: { content: '{"score": 1, "feedback": "ok"}' }, done: true, done_reason: "stop" };
    return route.fulfill({ json: replies === 1 ? cut : whole });
  });
  expect(await run(page, generate, SCHEMA)).toEqual({ value: { score: 1, feedback: "ok" } });
  expect(sent).toHaveLength(2);
  expect(sent[1].messages.at(-1).content).toContain("too long and was cut off. Make it much shorter.");
  expect(sent[1].messages.at(-1).content).not.toContain("not valid JSON");
});

test("only one request runs at a time, across tabs", async ({ page, context }) => {
  await useSettings(page, { chatModel: "fake-chat-slow" });
  const other = await context.newPage();
  await other.goto("/#/login");
  const events = [];
  const isPost = (request) => request.method() === "POST" && request.url().startsWith(FAKE_OLLAMA_URL);
  context.on("request", (request) => isPost(request) && events.push("start"));
  context.on("requestfinished", (request) => isPost(request) && events.push("end"));

  const first = run(page, ask);
  const second = run(other, ({ embedQuery }) => embedQuery("routers"));
  const third = run(other, ask);
  await Promise.all([first, second, third]);

  await expect.poll(() => events).toEqual(["start", "end", "start", "end", "start", "end"]);
});

test("an abort while waiting leaves the queue without sending", async ({ page }) => {
  await useSettings(page, { chatModel: "fake-chat-slow" });
  const sent = sentTo(page, "/api/chat");
  const result = await run(page, async ({ chat, generateJson, embedQuery }) => {
    const order = [];
    const messages = [{ role: "user", content: "routers" }];
    const first = chat({ messages }).then(() => order.push("first"));
    const controller = new AbortController();
    const waiting = [
      chat({ messages, signal: controller.signal }),
      generateJson({ prompt: "x", schema: {}, validate: () => null, signal: controller.signal }),
      embedQuery("x", { signal: controller.signal }),
    ].map((call) => call.catch((error) => order.push(error.name)));
    controller.abort();
    await Promise.all(waiting);
    const third = chat({ messages }).then(() => order.push("third"));
    await Promise.all([first, third]);
    return order;
  });
  expect(result).toEqual(["AbortError", "AbortError", "AbortError", "first", "third"]);
  expect(sent).toHaveLength(2);
});

test("an abort while running rejects with AbortError and frees the queue", async ({ page }) => {
  await useSettings(page, { chatModel: "fake-chat-slow" });
  for (const call of ["chat", "generateJson"]) {
    const started = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/chat"));
    const outcome = run(
      page,
      (ollama, name) => {
        window.controller = new AbortController();
        const options = { signal: window.controller.signal, messages: [], prompt: "x", schema: {}, validate: () => null };
        return ollama[name](options).then(
          () => "finished",
          (error) => error.name,
        );
      },
      call,
    );
    await started;
    await page.evaluate(() => window.controller.abort());
    expect(await outcome, call).toBe("AbortError");
  }

  // While the reply is streaming in.
  await useSettings(page, { chatModel: "fake-chat" });
  const names = await run(page, async ({ chat, checkHealth }) => {
    const controller = new AbortController();
    const stopped = await chat({
      messages: [{ role: "user", content: "routers forward packets" }],
      signal: controller.signal,
      onToken: () => controller.abort(),
    }).catch((error) => error.name);
    const health = await checkHealth({ signal: AbortSignal.abort() }).catch((error) => error.name);
    const next = await chat({ messages: [{ role: "user", content: "routers" }] });
    return [stopped, health, typeof next];
  });
  expect(names).toEqual(["AbortError", "AbortError", "string"]);
});

test("whileBusy warns before leaving only while work is running", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { whileBusy } = await import("/js/ui.js");
    const warns = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const seen = [warns()];
    let finishFirst;
    let failSecond;
    const first = whileBusy(() => new Promise((resolve) => (finishFirst = resolve)));
    const second = whileBusy(() => new Promise((resolve, reject) => (failSecond = reject)));
    seen.push(warns());
    finishFirst("done");
    seen.push(await first, warns());
    failSecond(new Error("broke"));
    seen.push(await second.catch((error) => error.message), warns());
    return seen;
  });
  expect(result).toEqual([false, true, "done", true, "broke", false]);
});

test("the tests are pointed at the fake server", async ({ page }) => {
  expect(await run(page, ({ getSettings }) => getSettings())).toEqual(FAKE_SETTINGS);
});
