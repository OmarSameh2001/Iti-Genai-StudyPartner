// Indexing: extract text, chunk, embed and save, one file at a time. The queue
// lives here, outside any page, so it carries on while the user moves around.
import { USER_KEY } from "./auth.js";
import { getDocument, getFile, NotFoundError, saveIndex, setDocumentStatus } from "./db.js";
import { chunkPagesInSlices, fileType } from "./logic.js";
import { embedDocuments, getSettings, OllamaError } from "./ollama.js";
import { whileBusy } from "./ui.js";

const BATCH = 16;
const PDFJS = new URL("../vendor/pdfjs/", import.meta.url).href;

/** A reason the file itself cannot be indexed, kept with the document. */
class FileProblem extends Error {}

/** Held while a document is being indexed, so no other tab starts on it. */
const lockName = (documentId) => `study-partner:index:${documentId}`;
const isLoggedIn = (userId) => localStorage.getItem(USER_KEY) === userId;

/* ---------- Events ---------- */

const listeners = new Set();
// Tells other tabs that a file's status changed.
const channel = new BroadcastChannel("study-partner:indexing");
channel.onmessage = () => emit({ type: "change" });

function emit(event) {
  for (const listener of listeners) listener(event);
}

/** A status was saved: tell this tab and the others. */
function changed() {
  emit({ type: "change" });
  channel.postMessage("change");
}

/**
 * `listener` gets { type: "progress" | "change" | "started" | "finished" },
 * the last two with a `filename` and, when finished, the `outcome` ("ready",
 * "failed" or "cancelled"). Stops when `signal` aborts.
 */
export function subscribe(listener, { signal }) {
  if (signal.aborted) return;
  listeners.add(listener);
  signal.addEventListener("abort", () => listeners.delete(listener));
}

/* ---------- The queue ---------- */

let queue = []; // { userId, documentId, filename }
let current = null; // the job being indexed: also { done, total, controller }
let draining = false;
let problem = null; // { userId, message }: why the queue stopped

const running = () => (current && !current.controller.signal.aborted ? current : null);

/**
 * What the queue is doing for this user: `job` ({ documentId, filename, done,
 * total }, total 0 while the file is being read) or null, the ids `waiting`,
 * and the `problem` that stopped it or null.
 */
export function indexingState(userId) {
  const job = running()?.userId === userId ? running() : null;
  return {
    job: job && { documentId: job.documentId, filename: job.filename, done: job.done, total: job.total },
    waiting: new Set(queue.filter((item) => item.userId === userId).map((item) => item.documentId)),
    problem: problem?.userId === userId ? problem.message : null,
  };
}

/** Whether this tab holds the document's lock, or is about to let go of it. */
export const isIndexingHere = (documentId) => current?.documentId === documentId;

/** Adds documents ({ id, filename }) to the queue, leaving out those already in it. */
export function indexDocuments(userId, documents) {
  if (!documents.length || !isLoggedIn(userId)) return;
  problem = null;
  for (const { id, filename } of documents) {
    if (running()?.documentId === id || queue.some((item) => item.documentId === id)) continue;
    queue.push({ userId, documentId: id, filename });
  }
  emit({ type: "progress" });
  drain();
}

function drop(wanted) {
  queue = queue.filter((item) => !wanted(item));
  if (current && wanted(current)) current.controller.abort();
  emit({ type: "progress" });
}

/** Stops the file being indexed and forgets those waiting. */
export const cancelIndexing = () => drop(() => true);
/** For a file that was deleted. */
export const cancelDocument = (documentId) => drop((item) => item.documentId === documentId);

/** Stops the work of anyone but this user; null stops everything (logged out). */
export function keepIndexingFor(userId) {
  if (problem && problem.userId !== userId) problem = null;
  if ([current, ...queue].some((item) => item && item.userId !== userId)) drop((item) => item.userId !== userId);
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    await whileBusy(async () => {
      while (queue.length) {
        current = { ...queue.shift(), done: 0, total: 0, controller: new AbortController() };
        try {
          // Not available means another tab is on this file already.
          await navigator.locks.request(lockName(current.documentId), { ifAvailable: true }, (lock) =>
            lock ? indexOne(current) : null,
          );
        } catch (error) {
          console.error(error);
        }
        current = null;
        emit({ type: "progress" });
      }
    });
  } finally {
    draining = false;
  }
}

/* ---------- One document ---------- */

/** A finished index is all or nothing, so one that exists is still good. */
const restingStatus = (record) => (record.embedModel ? "ready" : "uploaded");

/** Saves a status, unless the user logged out or the file is gone. */
async function saveStatus(userId, documentId, status, error = null) {
  if (!isLoggedIn(userId)) return;
  try {
    await setDocumentStatus(userId, documentId, { status, error });
  } catch (failure) {
    if (!(failure instanceof NotFoundError)) throw failure;
  }
  changed();
}

async function indexOne(job) {
  const { userId, documentId, filename, controller } = job;
  const { signal } = controller;
  let record;
  try {
    record = await getDocument(userId, documentId);
  } catch (error) {
    if (error instanceof NotFoundError) return;
    throw error;
  }
  if (signal.aborted || !isLoggedIn(userId)) return;
  // Another tab may have finished it while it waited here.
  if (record.status === "ready" && record.embedModel === getSettings().embedModel) return;

  await saveStatus(userId, documentId, "processing");
  emit({ type: "started", filename });
  let outcome = "cancelled";
  try {
    emit({ type: "progress" });
    const { pages, pageCount } = await extract(await getFile(userId, documentId), filename, signal);
    const chunks = await chunkPagesInSlices(pages, { pause: () => breathe(signal) });
    if (!chunks.length) throw new FileProblem("This file has no text.");
    const { embedModel, vectors } = await embedAll(job, chunks);
    signal.throwIfAborted();
    if (!isLoggedIn(userId)) return;
    await saveIndex(userId, documentId, {
      pages: pageCount,
      embedModel,
      chunks: chunks.map((chunk, index) => ({ ...chunk, vector: vectors[index] })),
    });
    outcome = "ready";
    changed();
  } catch (error) {
    if (error instanceof NotFoundError) return; // deleted meanwhile
    if (signal.aborted) {
      await saveStatus(userId, documentId, restingStatus(record));
      return;
    }
    // Ollama being away is not the file's fault, and the rest would fail the same way.
    const away = error instanceof OllamaError && ["unreachable", "model-missing"].includes(error.code);
    if (!away) outcome = "failed";
    // A file that already has an index keeps it: a failed second try must not take it away.
    if (away || record.embedModel) {
      const message = away ? error.message : `${filename} was not indexed again. ${reason(error)}`;
      problem = { userId, message };
      queue = [];
      await saveStatus(userId, documentId, restingStatus(record));
    } else {
      await saveStatus(userId, documentId, "failed", reason(error));
    }
  } finally {
    emit({ type: "finished", filename, outcome });
  }
}

function reason(error) {
  if (error instanceof FileProblem || error instanceof OllamaError) return error.message;
  console.error(error);
  if (error?.name === "QuotaExceededError") return "Browser storage is full. Delete some files and try again.";
  return "This file could not be indexed. Try again.";
}

/** Lets clicks and drawing happen. A message, unlike a timer, is not slowed in a hidden tab. */
async function breathe(signal) {
  await new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
  signal.throwIfAborted();
}

/** Vectors for every chunk, all from one model. */
async function embedAll(job, chunks) {
  const { signal } = job.controller;
  for (;;) {
    const embedModel = getSettings().embedModel;
    const vectors = [];
    job.total = chunks.length;
    job.done = 0;
    emit({ type: "progress" });
    // Starts again if the model is changed in Settings part way through.
    while (vectors.length < chunks.length && getSettings().embedModel === embedModel) {
      const batch = chunks.slice(vectors.length, vectors.length + BATCH);
      vectors.push(...(await embedDocuments(batch.map((chunk) => chunk.text), { signal })));
      // Throws NotFoundError when the file was deleted, here or in another tab.
      await getDocument(job.userId, job.documentId);
      job.done = vectors.length;
      emit({ type: "progress" });
    }
    if (vectors.length === chunks.length) return { embedModel, vectors };
  }
}

/* ---------- Text ---------- */

/** { pages: [{ page, text }], pageCount }; both page numbers are null for text files. */
async function extract(blob, filename, signal) {
  if (fileType(filename) === "pdf") return extractPdf(blob, signal);
  const text = decode(new Uint8Array(await blob.arrayBuffer()));
  if (!text.trim()) throw new FileProblem("This file has no text.");
  return { pages: [{ page: null, text }], pageCount: null };
}

/** UTF-16 when it says so with a byte order mark, otherwise UTF-8. Never guesses. */
function decode(bytes) {
  const [first, second] = bytes;
  const encoding =
    first === 0xff && second === 0xfe ? "utf-16le" : first === 0xfe && second === 0xff ? "utf-16be" : "utf-8";
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    // Zero characters mean UTF-16 without its mark, or not text at all.
    if (!text.includes("\0")) return text;
  } catch {
    // Some other encoding.
  }
  throw new FileProblem("This file is not UTF-8 text. Save it as UTF-8 and upload it again.");
}

async function extractPdf(blob, signal) {
  // Loaded only now: most visits never index a PDF.
  const pdfjs = await import(`${PDFJS}pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const task = pdfjs.getDocument({
    data,
    // Only some Chinese, Japanese and Korean PDFs need these, and the folder may be absent.
    cMapUrl: `${PDFJS}cmaps/`,
    cMapPacked: true,
    isEvalSupported: false,
    disableFontFace: true,
  });
  // PDF.js answers only when its worker does: cancelling must not wait for that.
  const cancelled = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  cancelled.catch(() => {});
  const unlessCancelled = (promise) => Promise.race([promise, cancelled]);
  try {
    const pdf = await unlessCancelled(task.promise);
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      signal.throwIfAborted();
      const page = await unlessCancelled(pdf.getPage(number));
      const { items } = await unlessCancelled(page.getTextContent());
      const text = items.map((item) => (item.str ?? "") + (item.hasEOL ? "\n" : "")).join("");
      // Put back together words that were hyphenated at the end of a line.
      pages.push({ page: number, text: text.replace(/(\p{L}\p{M}*)-\n(?=\p{Ll})/gu, "$1") });
      page.cleanup();
    }
    if (!pages.some(({ text }) => text.trim())) {
      // A missing character table (cmaps/) also ends here: PDF.js only warns.
      throw new FileProblem(
        "No text could be read from this PDF. It is probably scanned, or uses a font this app cannot read.",
      );
    }
    return { pages, pageCount: pdf.numPages };
  } catch (error) {
    if (signal.aborted || error instanceof FileProblem) throw error;
    if (error?.name === "PasswordException") {
      throw new FileProblem("This PDF is protected by a password. Upload a copy without one.");
    }
    console.warn(error);
    throw new FileProblem("This PDF is damaged and cannot be read.");
  } finally {
    const destroyed = task.destroy().catch((error) => console.warn(error));
    if (!signal.aborted) await destroyed;
  }
}

/* ---------- Interrupted work ---------- */

/**
 * For a document found "processing": once no tab is indexing it (at once if its
 * tab was closed), puts it back so it can be indexed again.
 */
export async function watchProcessing(userId, documentId, { signal }) {
  try {
    await navigator.locks.request(lockName(documentId), { signal }, async () => {
      const record = await getDocument(userId, documentId);
      if (record.status === "processing") await saveStatus(userId, documentId, restingStatus(record));
      else emit({ type: "change" });
    });
  } catch (error) {
    if (!signal.aborted && !(error instanceof NotFoundError)) console.error(error);
  }
}
