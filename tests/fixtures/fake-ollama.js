// A stand-in for Ollama, so tests never need the real model. It keeps no state:
// the model name in each request chooses the behaviour, so parallel tests
// cannot disturb each other.
//
//   fake-chat             normal replies
//   fake-chat-broken      never valid JSON
//   fake-chat-broken-once valid only once the messages contain the retry text
//   fake-chat-slow        normal, after SLOW_MS
//   fake-chat-error       HTTP 500
//   fake-chat-not-found   streams NOT_FOUND_REPLY
//   fake-embed, nomic-embed-text, bge-m3   normal vectors
//   fake-embed-error      HTTP 500
//
// Any other name gets Ollama's 404. A grade is right, or wrong when a message
// contains "wrong-answer", or partial when one contains "partial-answer".
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_PORT = Number(process.env.FAKE_OLLAMA_PORT ?? Number(process.env.TEST_PORT ?? 4174) + 1000);
export const FAKE_OLLAMA_URL = `http://localhost:${FAKE_PORT}`;
export const FAKE_SETTINGS = { baseUrl: FAKE_OLLAMA_URL, chatModel: "fake-chat", embedModel: "fake-embed" };
export const NOT_FOUND_REPLY = "This is not in your material.";
export const SLOW_MS = 1500;

const RETRY_TEXT = "previous reply was not usable";
const CHAT_MODELS = [
  "fake-chat",
  "fake-chat-broken",
  "fake-chat-broken-once",
  "fake-chat-slow",
  "fake-chat-error",
  "fake-chat-not-found",
];
const EMBED_MODELS = ["fake-embed", "fake-embed-error", "nomic-embed-text", "bge-m3"];

const wordsOf = (text) => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** A 64-number bag of words, so texts that share words score higher. */
export function fakeVector(text) {
  const vector = new Array(64).fill(0);
  for (const word of wordsOf(text.replace(/^search_(document|query): /, ""))) {
    let hash = 2166136261; // FNV-1a
    for (const char of word) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
    vector[(hash >>> 0) % vector.length] += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return vector.map((value) => value / length);
}

/** Words for a reply, taken from the end of the request, where the material usually is. */
function pickWords(messages) {
  const asked = messages.filter((m) => m.role === "user" && !m.content.includes(RETRY_TEXT)).at(-1)?.content ?? "";
  const words = [...new Set(wordsOf(asked.replace(/<\/?\w+>/g, " ")).filter((word) => word.length > 3).reverse())];
  return [...words, "alpha", "beta", "gamma", "delta"].slice(0, 4);
}

const sentenceIn = (messages) => messages.map((m) => /^Sentence: (.*)$/m.exec(m.content)?.[1]).find(Boolean) ?? "";

/** JSON for the schema of a question, a task or a grade. */
function structuredReply(schema, messages) {
  const [a, b, c, d] = pickWords(messages);
  const properties = schema?.properties ?? {};
  if (properties.score) {
    const all = messages.map((m) => m.content).join("\n");
    const score = all.includes("wrong-answer") ? 0 : all.includes("partial-answer") ? 0.5 : 1;
    return { score, feedback: `The answer was compared with what is said about ${a}.` };
  }
  if (properties.verdict) {
    const all = messages.map((m) => m.content).join("\n");
    const verdict = all.includes("wrong-answer") ? "wrong" : all.includes("partial-answer") ? "partial" : "correct";
    return { feedback: `The answer was compared with what is said about ${a}.`, verdict };
  }
  if (properties.replacement) {
    // Makes a statement false by changing its last word.
    return { phrase: wordsOf(sentenceIn(messages)).at(-1) ?? "", replacement: "gibberish" };
  }
  // A question on a fact or from own knowledge, a statement, or a topic alone.
  if (properties.question) {
    const reply = { question: `What is said about ${a}?`, topic: a };
    if (!properties.wrong1) return { ...reply, answer: `It concerns ${a} and ${b}.` };
    return { ...reply, answer: `Right: ${a}`, wrong1: `Wrong: ${b}`, wrong2: `Wrong: ${c}`, wrong3: `Wrong: ${d}` };
  }
  if (properties.statement) return { statement: `The subject covers ${a}.`, topic: a };
  if (properties.topic && Object.keys(properties).length === 1) {
    return { topic: wordsOf(sentenceIn(messages)).at(-1) ?? a };
  }
  if (properties.checklist) {
    return {
      topic: a,
      instructions: `Explain ${a} in your own words.`,
      checklist: [`Mentions ${a}`, `Mentions ${b}`, "Is in your own words"],
    };
  }
  const options = properties.options ?? {};
  const allowed = options.items?.enum ?? properties.answer?.enum;
  const reply = { topic: a, prompt: `What is said about ${a}?`, explanation: `The text mentions ${a} and ${b}.` };
  if (allowed?.includes("True") || options.minItems === 2 || options.maxItems === 2) {
    // A true/false prompt is a statement, not a question.
    return { ...reply, prompt: `The text mentions ${a}.`, options: ["True", "False"], answer: "True" };
  }
  if (options.maxItems === 0) return { ...reply, options: [], answer: `It concerns ${a} and ${b}.` };
  // The first option is always the right one.
  const choices = [`Right: ${a}`, `Wrong: ${b}`, `Wrong: ${c}`, `Wrong: ${d}`];
  return { ...reply, options: choices, answer: choices[0] };
}

function send(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function chat(body, response) {
  const { model, messages, format, stream = true } = body;
  if (model === "fake-chat-slow") await new Promise((done) => setTimeout(done, SLOW_MS));
  let content;
  const broken =
    model === "fake-chat-broken" ||
    (model === "fake-chat-broken-once" && !messages.some((m) => m.content.includes(RETRY_TEXT)));
  if (broken) content = "{ this is not JSON";
  else if (format) content = JSON.stringify(structuredReply(format, messages));
  else if (model === "fake-chat-not-found") content = NOT_FOUND_REPLY;
  else content = `According to your material, ${pickWords(messages).join(" ")} [1].`;

  const message = (text) => ({ role: "assistant", content: text });
  if (!stream) {
    send(response, 200, { model, message: message(content), done: true });
    return;
  }
  response.writeHead(200, { "Content-Type": "application/x-ndjson" });
  for (const piece of content.match(/\S+\s*/g)) {
    response.write(`${JSON.stringify({ model, message: message(piece), done: false })}\n`);
  }
  response.end(`${JSON.stringify({ model, message: message(""), done: true })}\n`);
}

async function handle(request, response) {
  // Like Ollama, which accepts pages served from localhost.
  const origin = request.headers.origin;
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  }
  if (request.method === "OPTIONS") return void response.writeHead(204).end();
  const route = `${request.method} ${request.url}`;
  if (route === "GET /api/version") return send(response, 200, { version: "0.0.0-fake" });
  if (route === "GET /api/tags") {
    const models = [...CHAT_MODELS, ...EMBED_MODELS].map((name) => ({ name: `${name}:latest`, model: `${name}:latest` }));
    return send(response, 200, { models });
  }
  if (route !== "POST /api/chat" && route !== "POST /api/embed") return send(response, 404, { error: "not found" });

  const body = await readBody(request);
  const model = String(body.model).replace(/:latest$/, "");
  const known = request.url === "/api/chat" ? CHAT_MODELS : EMBED_MODELS;
  if (!known.includes(model)) return send(response, 404, { error: `model '${body.model}' not found` });
  if (model.endsWith("-error")) return send(response, 500, { error: "fake failure" });
  if (request.url === "/api/chat") return chat({ ...body, model }, response);
  const input = Array.isArray(body.input) ? body.input : [body.input];
  return send(response, 200, { model, embeddings: input.map(fakeVector) });
}

// Listens only when run as a program; tests import the constants above.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error(error);
      response.destroy();
    });
  }).listen(FAKE_PORT, "localhost");
}
