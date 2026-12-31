// The only file that talks to Ollama. The messages of its errors are shown to
// the user, so they say what to do.
import { ollamaUrlError } from "./logic.js";

/** localStorage key holding { baseUrl, chatModel, embedModel }. */
export const SETTINGS_KEY = "study-partner:settings";

export const DEFAULT_SETTINGS = Object.freeze({
  baseUrl: "http://localhost:11434",
  chatModel: "qwen3.5-256k:0.8b",
  embedModel: "nomic-embed-text",
});

/** Put in the second request of generateJson; the fake server looks for it too. */
export const RETRY_TEXT = "Your previous reply was not usable";

/**
 * The default chat model is a local copy of `fallback` with a larger default
 * context, which num_ctx overrides anyway. The registry has only `fallback`.
 */
export const CHAT_FALLBACK = Object.freeze({ model: "qwen3.5-256k:0.8b", fallback: "qwen3.5:0.8b" });

let fallbackActive = false; // `model` was found missing while this page was open

const NUM_CTX = 4096;
const HEALTH_TIMEOUT_MS = 5000;
const LOCK = "study-partner:ollama";

export class OllamaError extends Error {
  /** `code` is "unreachable", "model-missing", "bad-reply" or "failed". */
  constructor(message, code) {
    super(message);
    this.name = "OllamaError";
    this.code = code;
  }
}

/* ---------- Settings ---------- */

/** The address without a trailing slash, or null when it may not be used. */
function cleanUrl(value) {
  if (typeof value !== "string" || ollamaUrlError(value.trim())) return null;
  return new URL(value.trim()).origin;
}

export function getSettings() {
  let stored = null;
  try {
    stored = JSON.parse(localStorage.getItem(SETTINGS_KEY));
  } catch {
    // Unreadable: the defaults apply.
  }
  const name = (key) => (typeof stored?.[key] === "string" && stored[key].trim()) || DEFAULT_SETTINGS[key];
  return {
    baseUrl: cleanUrl(stored?.baseUrl) ?? DEFAULT_SETTINGS.baseUrl,
    chatModel: name("chatModel").trim(),
    embedModel: name("embedModel").trim(),
  };
}

/** Saves the given settings over the current ones. */
export function saveSettings(settings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...getSettings(), ...settings }));
  fallbackActive = false;
}

// Saved in another tab. (Node, which runs the unit tests, has no window.)
globalThis.window?.addEventListener("storage", (event) => {
  if (event.key === SETTINGS_KEY) fallbackActive = false;
});

/* ---------- Requests ---------- */

const unreachable = (baseUrl) =>
  new OllamaError(`Ollama is not reachable at ${baseUrl}. Start Ollama and try again.`, "unreachable");

const badResponse = () => new OllamaError("Ollama sent a reply this app cannot read. Try again.", "failed");

/** One request at a time, across tabs. An aborted waiter leaves the queue. */
const locked = (signal, work) => navigator.locks.request(LOCK, { signal }, work);

/** A network or parsing error as the caller should see it. An abort stays an abort. */
function fail(error, signal, replacement) {
  signal?.throwIfAborted();
  throw error instanceof OllamaError ? error : replacement;
}

/** The command that installs a model, or its stand-in from the registry. */
export function pullCommand(model) {
  return `ollama pull ${model === CHAT_FALLBACK.model ? CHAT_FALLBACK.fallback : model}`;
}

const notInstalled = (model) =>
  new OllamaError(
    `The model "${model}" is not installed. Run \`${pullCommand(model)}\`, ` +
      "or choose another installed model in Settings.",
    "model-missing",
  );

async function post({ baseUrl }, path, body, signal) {
  let response;
  try {
    response = await fetch(baseUrl + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    fail(error, signal, unreachable(baseUrl));
  }
  if (response.ok) return response;
  const detail = await response.json().then(
    (value) => String(value?.error ?? ""),
    () => "",
  );
  signal?.throwIfAborted();
  if (response.status === 404 && /model.*not found/i.test(detail)) {
    throw notInstalled(body.model);
  }
  throw new OllamaError(`Ollama reported an error: ${detail.slice(0, 200) || response.status}. Try again.`, "failed");
}

/**
 * Posts a chat request, using the fallback model when the default is not
 * installed. Call it inside the lock, so both tries count as one request.
 */
async function postChat(settings, body, signal) {
  const send = (model) => post(settings, "/api/chat", { ...body, model }, signal);
  if (body.model !== CHAT_FALLBACK.model) return send(body.model);
  if (!fallbackActive) {
    try {
      return await send(body.model);
    } catch (error) {
      if (error.code !== "model-missing") throw error;
    }
    signal?.throwIfAborted();
  }
  try {
    const response = await send(CHAT_FALLBACK.fallback);
    fallbackActive = true;
    return response;
  } catch (error) {
    if (error.code !== "model-missing") throw error;
    fallbackActive = false;
    throw notInstalled(CHAT_FALLBACK.model);
  }
}

async function readJson(response, signal) {
  try {
    return await response.json();
  } catch (error) {
    fail(error, signal, badResponse());
  }
}

/* ---------- Health ---------- */

/** "x" and "x:latest" are the same model. */
function fullName(model) {
  return model.slice(model.lastIndexOf("/") + 1).includes(":") ? model : `${model}:latest`;
}

/**
 * Resolves with { reachable, chat, embed, chatModel }. `chatModel` is the model
 * chat requests will use, which may be the fallback. `settings` checks values
 * that are not saved yet. Only an abort by the caller rejects.
 */
export async function checkHealth({ signal, settings = getSettings() } = {}) {
  const timeout = AbortSignal.timeout(HEALTH_TIMEOUT_MS);
  try {
    const response = await fetch(`${settings.baseUrl}/api/tags`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw badResponse();
    const { models } = await response.json();
    const names = new Set(models.map((model) => fullName(model.name)));
    const has = (model) => names.has(fullName(model));
    let { chatModel } = settings;
    if (chatModel === CHAT_FALLBACK.model) {
      if (has(chatModel)) fallbackActive = false; // installed since it was found missing
      else if (has(CHAT_FALLBACK.fallback)) chatModel = CHAT_FALLBACK.fallback;
    }
    return { reachable: true, chat: has(chatModel), embed: has(settings.embedModel), chatModel };
  } catch {
    signal?.throwIfAborted();
    return { reachable: false, chat: false, embed: false, chatModel: settings.chatModel };
  }
}

/* ---------- Embeddings ---------- */

async function embed(texts, prefix, signal) {
  signal?.throwIfAborted();
  if (!texts.length) return [];
  const settings = getSettings();
  const model = settings.embedModel;
  // Only nomic-embed-text was trained with these prefixes.
  const nomic = model.slice(model.lastIndexOf("/") + 1).startsWith("nomic-embed-text");
  const input = nomic ? texts.map((text) => prefix + text) : texts;
  return locked(signal, async () => {
    const response = await post(settings, "/api/embed", { model, input }, signal);
    const vectors = (await readJson(response, signal))?.embeddings;
    const usable =
      Array.isArray(vectors) &&
      vectors.length === texts.length &&
      vectors.every((v) => Array.isArray(v) && v.length > 0 && v.length === vectors[0].length);
    if (!usable) throw badResponse();
    return vectors;
  });
}

/** One vector per text, in order, for storing. */
export function embedDocuments(texts, { signal } = {}) {
  return embed(texts, "search_document: ", signal);
}

/** The vector for a question, for searching. */
export async function embedQuery(text, { signal } = {}) {
  const [vector] = await embed([text], "search_query: ", signal);
  return vector;
}

/* ---------- Chat ---------- */

function chatBody(model, messages, { stream, maxTokens, temperature, format }) {
  const options = { num_ctx: NUM_CTX, num_predict: maxTokens };
  if (temperature !== undefined) options.temperature = temperature;
  // A thinking model would spend the token limit on reasoning that is never shown.
  return { model, messages, stream, format, think: false, options };
}

/** The objects of a newline-delimited JSON body, however it is split into chunks. */
async function* jsonLines(response, signal) {
  const reader = response.body.getReader();
  // Streaming mode keeps a character that is split across two chunks.
  const decoder = new TextDecoder();
  let rest = "";
  try {
    for (;;) {
      let lines;
      let ended;
      try {
        const { value, done } = await reader.read();
        ended = done;
        rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
        lines = rest.split("\n");
        rest = done ? "" : lines.pop();
      } catch (error) {
        fail(error, signal, new OllamaError("The connection to Ollama was lost. Try again.", "failed"));
      }
      for (const line of lines) {
        if (!line.trim()) continue;
        let value;
        try {
          value = JSON.parse(line);
        } catch {
          throw badResponse();
        }
        yield value;
      }
      if (ended) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Streams a reply, giving each new piece to `onToken`. Resolves with the full text.
 * `onDone` gets Ollama's done_reason: "length" means maxTokens cut the reply.
 */
export async function chat({ messages, onToken, onDone, signal, maxTokens = 700, temperature }) {
  signal?.throwIfAborted();
  const settings = getSettings();
  const body = chatBody(settings.chatModel, messages, { stream: true, maxTokens, temperature });
  return locked(signal, async () => {
    const response = await postChat(settings, body, signal);
    let text = "";
    for await (const part of jsonLines(response, signal)) {
      signal?.throwIfAborted();
      if (part?.error) {
        throw new OllamaError(`Ollama reported an error: ${String(part.error).slice(0, 200)}. Try again.`, "failed");
      }
      const piece = part?.message?.content;
      if (piece) {
        text += piece;
        onToken?.(piece);
      }
      if (part?.done) {
        onDone?.(part.done_reason);
        return text;
      }
    }
    throw new OllamaError("The reply from Ollama was cut off. Try again.", "failed");
  });
}

/** { value } from a usable reply, or { problem } saying what is wrong with it. */
function readReply(content, validate) {
  let value;
  try {
    value = JSON.parse(content);
  } catch {
    return { problem: "It was not valid JSON." };
  }
  const problem = validate(value);
  return problem ? { problem } : { value };
}

/**
 * Asks for JSON fitting `schema`. `validate(value)` returns a problem or null.
 * A bad reply is asked for once more; a second one rejects with "bad-reply".
 */
export async function generateJson({ system, prompt, schema, validate, signal, maxTokens = 700, temperature }) {
  signal?.throwIfAborted();
  const settings = getSettings();
  const messages = [
    ...(system ? [{ role: "system", content: system }] : []),
    { role: "user", content: prompt },
  ];
  let problem;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // The bad reply itself is left out, to stay within num_ctx.
    const sent = problem
      ? [...messages, { role: "user", content: `${RETRY_TEXT}: ${problem} Reply with only JSON that fits the schema.` }]
      : messages;
    const body = chatBody(settings.chatModel, sent, { stream: false, format: schema, maxTokens, temperature });
    const data = await locked(signal, async () => readJson(await postChat(settings, body, signal), signal));
    const reply = readReply(data?.message?.content, validate);
    if (!reply.problem) return reply.value;
    // A reply cut off by num_predict is rarely valid; say why, so the next one is shorter.
    problem = data?.done_reason === "length" ? "It was too long and was cut off. Make it much shorter." : reply.problem;
  }
  throw new OllamaError(
    "The model did not give a usable answer after two tries. Try again, or choose another chat model in Settings.",
    "bad-reply",
  );
}
