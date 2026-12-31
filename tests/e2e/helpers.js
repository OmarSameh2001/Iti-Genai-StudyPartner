import * as logic from "../../js/logic.js";
import { FAKE_SETTINGS, fakeVector } from "../fixtures/fake-ollama.js";

export { FAKE_OLLAMA_URL, FAKE_SETTINGS, fakeVector, NOT_FOUND_REPLY, SLOW_MS } from "../fixtures/fake-ollama.js";

/**
 * Saves some of the AI settings over the current ones, e.g.
 * { chatModel: "fake-chat-slow" }. A page already showing keeps its header
 * status until it is reloaded or 30 seconds pass.
 */
export async function useSettings(page, partial) {
  if (!page.url().startsWith("http")) await page.goto("/");
  await page.evaluate(async (settings) => {
    (await import("/js/ollama.js")).saveSettings(settings);
  }, partial);
}

/**
 * Creates a subject with indexed documents for the logged-in user (see
 * signInAs), without the UI. `files` is [{ filename, text }] or
 * [{ filename, pages: [{ page, text }] }]; chunks get the fake server's vectors.
 * Resolves with { subjectId, documents: [{ id, filename }] }.
 */
export async function addSubjectWithText(page, name, files, { embedModel = FAKE_SETTINGS.embedModel } = {}) {
  const prepared = files.map(({ filename, text, pages }) => {
    pages ??= [{ page: filename.toLowerCase().endsWith(".pdf") ? 1 : null, text }];
    const chunks = logic.chunkPages(pages).map((chunk) => ({ ...chunk, vector: fakeVector(chunk.text) }));
    return { filename, pages: pages.length, text: pages.map((p) => p.text).join("\n"), chunks };
  });
  return page.evaluate(
    async ({ name, prepared, embedModel }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
      const subject = await db.addSubject(userId, name);
      const documents = [];
      for (const { filename, pages, text, chunks } of prepared) {
        const { id } = await db.addDocument(userId, subject.id, { filename, blob: new Blob([text]) });
        await db.saveIndex(userId, id, { pages, embedModel, chunks });
        documents.push({ id, filename });
      }
      return { subjectId: subject.id, documents };
    },
    { name, prepared, embedModel },
  );
}

/**
 * Creates a user directly in the database and logs them in, for tests that are
 * not about the login gate. Ends on the subjects page.
 */
export async function signInAs(page, username = "student") {
  await page.goto("/");
  await page.evaluate(async (name) => {
    const { addUser } = await import("/js/db.js");
    const { USER_KEY } = await import("/js/auth.js");
    const user = await addUser({ username: name, passwordHash: "unused", salt: "unused" });
    localStorage.setItem(USER_KEY, user.id);
  }, username);
  await page.goto("/#/");
}

/** Every record in one IndexedDB store, to check what is really saved. */
export function readStore(page, storeName) {
  return page.evaluate(
    (name) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("study-partner");
        request.onerror = () => reject(request.error);
        // Only reached if the app has not made the database: do not make an empty one.
        request.onupgradeneeded = () => request.transaction.abort();
        request.onsuccess = () => {
          const db = request.result;
          const all = db.transaction(name).objectStore(name).getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            db.close();
            resolve(all.result);
          };
        };
      }),
    storeName,
  );
}
