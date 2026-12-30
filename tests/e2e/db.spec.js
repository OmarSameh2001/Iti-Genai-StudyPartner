import { expect, test } from "@playwright/test";
import { readStore, signInAs } from "./helpers.js";

const USER_KEY = "study-partner:user-id";

const stores = async (page) => ({
  subjects: await readStore(page, "subjects"),
  documents: await readStore(page, "documents"),
  files: (await readStore(page, "files")).map(({ id }) => id),
});

test("another user cannot change a subject or its files", async ({ page }) => {
  await signInAs(page, "owner");
  const ids = await page.evaluate(async (key) => {
    const { addDocument, addSubject } = await import("/js/db.js");
    const userId = localStorage.getItem(key);
    const subject = await addSubject(userId, "Networks");
    const record = await addDocument(userId, subject.id, { filename: "a.txt", blob: new Blob(["a"]) });
    return { subjectId: subject.id, documentId: record.id };
  }, USER_KEY);
  const before = await stores(page);
  await signInAs(page, "other");

  const errors = await page.evaluate(
    async ({ key, subjectId, documentId }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem(key);
      const attempts = {
        renameSubject: () => db.renameSubject(userId, subjectId, "Taken"),
        deleteSubject: () => db.deleteSubject(userId, subjectId),
        addDocument: () => db.addDocument(userId, subjectId, { filename: "b.txt", blob: new Blob(["b"]) }),
        deleteDocument: () => db.deleteDocument(userId, documentId),
      };
      const results = {};
      for (const [name, attempt] of Object.entries(attempts)) {
        results[name] = await attempt().then(
          () => "allowed",
          (error) => error.name,
        );
      }
      return results;
    },
    { key: USER_KEY, ...ids },
  );

  expect(errors).toEqual({
    renameSubject: "NotFoundError",
    deleteSubject: "NotFoundError",
    addDocument: "NotFoundError",
    deleteDocument: "NotFoundError",
  });
  expect(await stores(page)).toEqual(before);
});
