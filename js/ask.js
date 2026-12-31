// Ask: finds the passages for a question and has the model answer from them.
import { listChunks, listDocuments } from "./db.js";
import {
  askPrompt,
  citedSources,
  isNotInMaterial,
  keepCitations,
  supportedSources,
  topChunks,
  unsupportedNumbers,
  visibleAnswer,
} from "./logic.js";
import { chat, embedQuery, getSettings, OllamaError } from "./ollama.js";

/**
 * Below this similarity no passage is close enough to ask the model about.
 * Kept low: covered and uncovered questions overlap, so the model decides too.
 */
export const MIN_SIMILARITY = 0.45;
export const NOT_FOUND_TEXT = "This is not in your material.";

const SOURCE_COUNT = 5;
const REPLY_TOKENS = 600;
// Of num_ctx 4096: what is left after the reply, with room for a rough estimate.
const PROMPT_TOKENS = 2900;

/** "ready", "none" (no indexed file) or "other-model" (indexed with another embedding model). */
export async function indexState(userId, subjectId) {
  // An index is saved all or nothing, so it counts even while its file is being indexed again.
  const indexed = (await listDocuments(userId, subjectId)).filter((record) => record.embedModel);
  const { embedModel } = getSettings();
  if (indexed.some((record) => record.embedModel === embedModel)) return "ready";
  return indexed.length ? "other-model" : "none";
}

/**
 * Answers from this subject's files only. `onSources` is called just before the
 * model starts writing; `onText` gets the answer so far, safe to show.
 * Resolves with { status, text, sources, cited }: status is "answered",
 * "not-found" or "no-index". Sources are { n, filename, page, text },
 * `cutShort` says the reply ran out of room, `reply` is the model's own text, and
 * `unsupported` lists numbers in it that no source has.
 */
export async function askQuestion({ userId, subjectId, question, history, signal, onSources, onText }) {
  const { embedModel } = getSettings();
  const chunks = await listChunks(userId, subjectId, { embedModel });
  if (!chunks.length) return { status: "no-index" };
  const search = async (query) => topChunks(await embedQuery(query, { signal }), chunks, SOURCE_COUNT);
  const notFound = { status: "not-found", text: NOT_FOUND_TEXT, sources: [], cited: false };
  let closest = await search(question);
  // "Why is that?" says too little by itself: try it with the question before.
  const previous = history.at(-1)?.question;
  if (closest[0].score < MIN_SIMILARITY && previous) closest = await search(`${previous}\n${question}`);
  if (closest[0].score < MIN_SIMILARITY) return notFound;

  const { messages, used } = askPrompt({ question, chunks: closest, history, maxTokens: PROMPT_TOKENS });
  const sources = used.map(({ filename, page, text }, index) => ({ n: index + 1, filename, page, text }));
  signal?.throwIfAborted();
  onSources?.(sources);
  let written = "";
  let cutShort = false;
  const reply = await chat({
    messages,
    signal,
    maxTokens: REPLY_TOKENS,
    temperature: 0,
    onDone: (reason) => {
      cutShort = reason === "length";
    },
    onToken: (piece) => {
      written += piece;
      onText?.(visibleAnswer(written));
    },
  });
  const text = reply.trim();
  if (!text) throw new OllamaError("The model gave no answer. Try again.", "bad-reply");
  if (isNotInMaterial(text)) return notFound;
  return { status: "answered", reply: text, cutShort, ...answerSources(text, sources, question) };
}

/**
 * What to show for a reply: the sources that bear it out, or all it was given,
 * and the text without the numbers of any others. With a number that is in no
 * source, they are not presented as bearing it out.
 */
export function answerSources(reply, sources, question) {
  const numbers = supportedSources(reply, sources, citedSources(reply, sources.length));
  const text = keepCitations(reply, numbers);
  const unsupported = unsupportedNumbers(reply, sources, question);
  return {
    text,
    sources: numbers.length ? numbers.map((n) => sources[n - 1]) : sources,
    cited: numbers.length > 0 && unsupported.length === 0,
    unsupported,
  };
}
