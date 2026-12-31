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

const ALL_STORES = ["subjects", "documents", "files", "chunks", "quizzes", "questions", "attempts", "tasks"];

/** Every record of every subject store, with blobs and vectors left as ids. */
async function snapshot(page) {
  const result = {};
  for (const name of ALL_STORES) {
    result[name] = (await readStore(page, name)).map(({ blob, vector, ...record }) => record);
  }
  return result;
}

/**
 * A subject with two indexed files. Quiz "mixed" has a question from each file,
 * quiz "single" only from the first, and "own" one from no file. Each question
 * has an attempt, and each file and no file has a task.
 */
function seed(page, name) {
  return page.evaluate(
    async ({ key, name }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem(key);
      const subject = await db.addSubject(userId, name);
      const documents = [];
      for (const filename of ["one.pdf", "two.txt"]) {
        const record = await db.addDocument(userId, subject.id, { filename, blob: new Blob([filename]) });
        await db.saveIndex(userId, record.id, {
          pages: 1,
          embedModel: "fake-embed",
          chunks: [{ page: filename === "one.pdf" ? 1 : null, text: filename, vector: [1, 0] }],
        });
        documents.push(record.id);
      }
      const [one, two] = documents;
      const ids = { subjectId: subject.id, one, two };
      for (const [quizName, sources] of Object.entries({ mixed: [one, two], single: [one], own: [null] })) {
        const quiz = await db.addQuiz(userId, subject.id, { difficulty: "easy" });
        ids[quizName] = quiz.id;
        const answers = [];
        for (const documentId of sources) {
          const question = await db.addQuestion(userId, quiz.id, {
            type: "short-answer",
            topic: "t",
            prompt: "p",
            options: [],
            answer: "a",
            explanation: "e",
            documentId,
            chunkId: documentId && `${documentId}:0`,
          });
          answers.push({ questionId: question.id, userAnswer: "u", score: null, feedback: "" });
        }
        const [attempt] = await db.addAttempts(userId, quiz.id, answers);
        ids[`${quizName}Question`] = answers[0].questionId;
        ids.attempt = attempt.id;
      }
      for (const documentId of [one, two, null]) {
        const task = await db.addTask(userId, subject.id, {
          documentId,
          topic: "t",
          instructions: "i",
          checklist: ["a", "b"],
        });
        ids.task = task.id;
      }
      return ids;
    },
    { key: USER_KEY, name },
  );
}

test("another user cannot read or change anything made from a subject", async ({ page }) => {
  await signInAs(page, "owner");
  const ids = await seed(page, "Networks");
  await signInAs(page, "other");
  const mine = await seed(page, "Mine");
  const before = await snapshot(page);

  const results = await page.evaluate(
    async ({ key, ids, mine }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem(key);
      const { subjectId, one, mixed, mixedQuestion, attempt, task } = ids;
      const fields = { topic: "t", instructions: "i", checklist: ["a", "b"] };
      const attempts = {
        getDocument: () => db.getDocument(userId, one),
        getFile: () => db.getFile(userId, one),
        setDocumentStatus: () => db.setDocumentStatus(userId, one, { status: "failed", error: "no" }),
        saveIndex: () => db.saveIndex(userId, one, { pages: 1, embedModel: "fake-embed", chunks: [] }),
        listChunks: () => db.listChunks(userId, subjectId, { embedModel: "fake-embed" }),
        addQuiz: () => db.addQuiz(userId, subjectId, { difficulty: "easy" }),
        addQuestion: () => db.addQuestion(userId, mixed, {}),
        addQuestionFromTheirFile: () => db.addQuestion(userId, mine.mixed, { documentId: one }),
        getQuiz: () => db.getQuiz(userId, mixed),
        listQuizzes: () => db.listQuizzes(userId, subjectId),
        deleteQuiz: () => db.deleteQuiz(userId, mixed),
        addAttempts: () => db.addAttempts(userId, mixed, [{ questionId: mixedQuestion }]),
        addAttemptsToTheirQuestion: () => db.addAttempts(userId, mine.mixed, [{ questionId: mixedQuestion }]),
        updateAttempt: () => db.updateAttempt(userId, attempt, { score: 1, feedback: "x" }),
        listProgress: () => db.listProgress(userId, subjectId),
        addTask: () => db.addTask(userId, subjectId, fields),
        addTaskFromTheirFile: () => db.addTask(userId, mine.subjectId, { ...fields, documentId: one }),
        listTasks: () => db.listTasks(userId, subjectId),
        updateTask: () => db.updateTask(userId, task, { status: "done" }),
        deleteTask: () => db.deleteTask(userId, task),
      };
      const results = {};
      for (const [name, run] of Object.entries(attempts)) {
        results[name] = await run().then(
          () => "allowed",
          (error) => error.name,
        );
      }
      results.getChunk = await db.getChunk(userId, `${one}:0`);
      return results;
    },
    { key: USER_KEY, ids, mine },
  );

  const { getChunk, ...errors } = results;
  expect(getChunk).toBeNull();
  expect(Object.keys(errors)).toHaveLength(20);
  for (const [name, error] of Object.entries(errors)) expect(error, name).toBe("NotFoundError");
  expect(await snapshot(page)).toEqual(before);
});

/** What is left of one subject, by store. */
const belonging = (all, { subjectId, one, two }) =>
  Object.fromEntries(
    Object.entries(all).map(([name, records]) => [
      name,
      records.filter((r) => r.id === subjectId || r.subjectId === subjectId || r.id === one || r.id === two),
    ]),
  );

test("deleting a subject leaves nothing of it in any store, and others untouched", async ({ page }) => {
  await signInAs(page);
  const gone = await seed(page, "Gone");
  const kept = await seed(page, "Kept");
  const before = await snapshot(page);
  for (const name of ALL_STORES) expect(belonging(before, gone)[name].length, name).toBeGreaterThan(0);

  await page.evaluate(
    async ({ key, subjectId }) => {
      const { deleteSubject } = await import("/js/db.js");
      await deleteSubject(localStorage.getItem(key), subjectId);
    },
    { key: USER_KEY, subjectId: gone.subjectId },
  );

  const after = await snapshot(page);
  expect(after).toEqual(belonging(before, kept));
});

test("deleting a file removes what was made from it, and nothing else", async ({ page }) => {
  await signInAs(page);
  const ids = await seed(page, "Networks");
  await seed(page, "Kept");
  const before = await snapshot(page);

  await page.evaluate(
    async ({ key, one }) => {
      const { deleteDocument } = await import("/js/db.js");
      await deleteDocument(localStorage.getItem(key), one);
    },
    { key: USER_KEY, one: ids.one },
  );

  const goneQuestions = before.questions.filter((q) => q.documentId === ids.one).map((q) => q.id);
  expect(goneQuestions).toHaveLength(2);
  expect(await snapshot(page)).toEqual({
    subjects: before.subjects,
    documents: before.documents.filter((r) => r.id !== ids.one),
    files: before.files.filter((r) => r.id !== ids.one),
    chunks: before.chunks.filter((r) => r.documentId !== ids.one),
    quizzes: before.quizzes.filter((r) => r.id !== ids.single),
    questions: before.questions.filter((r) => r.documentId !== ids.one),
    attempts: before.attempts.filter((r) => !goneQuestions.includes(r.questionId)),
    tasks: before.tasks.filter((r) => r.documentId !== ids.one),
  });
});

test("a failed re-index leaves the old chunks and status as they were", async ({ page }) => {
  await signInAs(page);
  const ids = await seed(page, "Networks");
  const before = await snapshot(page);

  const error = await page.evaluate(
    async ({ key, one }) => {
      const { saveIndex } = await import("/js/db.js");
      // The second chunk cannot be stored, after the old ones are gone and the first is added.
      const chunks = [
        { page: 1, text: "new", vector: [0, 1] },
        { page: 1, text: () => {}, vector: [0, 1] },
      ];
      return saveIndex(localStorage.getItem(key), one, { pages: 9, embedModel: "other", chunks }).then(
        () => "saved",
        (failure) => failure.name,
      );
    },
    { key: USER_KEY, one: ids.one },
  );

  expect(error).toBe("DataCloneError");
  expect(await snapshot(page)).toEqual(before);
});

test("deleting a file keeps a quiz that never had questions", async ({ page }) => {
  await signInAs(page);
  const ids = await seed(page, "Networks");

  const left = await page.evaluate(
    async ({ key, ids }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem(key);
      const empty = await db.addQuiz(userId, ids.subjectId, { difficulty: "easy" });
      await db.deleteDocument(userId, ids.one);
      const quizzes = await db.listQuizzes(userId, ids.subjectId);
      return { empty: empty.id, quizzes: quizzes.map((quiz) => quiz.id) };
    },
    { key: USER_KEY, ids },
  );

  expect(left.quizzes.sort()).toEqual([left.empty, ids.mixed, ids.own].sort());
});

test("a question or task for a deleted file is refused, not orphaned", async ({ page }) => {
  await signInAs(page);
  const ids = await seed(page, "Networks");

  const errors = await page.evaluate(
    async ({ key, ids }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem(key);
      await db.deleteDocument(userId, ids.one);
      const name = (promise) => promise.then(() => "allowed", (error) => error.name);
      return [
        await name(db.addQuestion(userId, ids.mixed, { documentId: ids.one, chunkId: `${ids.one}:0` })),
        await name(db.addTask(userId, ids.subjectId, { documentId: ids.one })),
        await name(db.saveIndex(userId, ids.one, { pages: 1, embedModel: "fake-embed", chunks: [] })),
      ];
    },
    { key: USER_KEY, ids },
  );

  expect(errors).toEqual(["NotFoundError", "NotFoundError", "NotFoundError"]);
  const after = await snapshot(page);
  for (const name of ["chunks", "questions", "tasks"]) {
    expect(after[name].filter((r) => r.documentId === ids.one), name).toEqual([]);
  }
});

test("indexing, quizzes, attempts and tasks are saved and read back", async ({ page }) => {
  await signInAs(page);
  const result = await page.evaluate(async (key) => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem(key);
    const { id: subjectId } = await db.addSubject(userId, "Networks");
    const record = await db.addDocument(userId, subjectId, { filename: "a.txt", blob: new Blob(["hello"]) });
    const file = await (await db.getFile(userId, record.id)).text();

    await db.setDocumentStatus(userId, record.id, { status: "failed", error: "No model" });
    const failed = await db.getDocument(userId, record.id);

    const chunks = Array.from({ length: 12 }, (_, i) => ({ page: null, text: `c${i}`, vector: [i, 1] }));
    const options = { pages: 1, embedModel: "fake-embed" };
    await db.saveIndex(userId, record.id, { ...options, chunks });
    const all = await db.listChunks(userId, subjectId, { embedModel: "fake-embed" });
    await db.saveIndex(userId, record.id, { ...options, chunks: chunks.slice(0, 2) });
    const replaced = await db.listChunks(userId, subjectId, { embedModel: "fake-embed" });
    const otherModel = await db.listChunks(userId, subjectId, { embedModel: "other" });
    await db.setDocumentStatus(userId, record.id, { status: "processing" });
    const whileProcessing = await db.listChunks(userId, subjectId, { embedModel: "fake-embed" });
    const ready = await db.getDocument(userId, record.id);
    const chunk = await db.getChunk(userId, `${record.id}:1`);
    const missingChunk = await db.getChunk(userId, `${record.id}:5`);

    const first = await db.addQuiz(userId, subjectId, { difficulty: "easy" });
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 2)));
    const second = await db.addQuiz(userId, subjectId, { difficulty: "hard" });
    const question = { type: "short-answer", topic: "t", options: [], answer: "a", explanation: "e" };
    const q1 = await db.addQuestion(userId, first.id, {
      ...question,
      prompt: "1",
      documentId: record.id,
      chunkId: `${record.id}:0`,
    });
    await db.addQuestion(userId, first.id, { ...question, prompt: "2" });
    const attempts = await db.addAttempts(userId, first.id, [{ questionId: q1.id, userAnswer: "u", score: null }]);
    await db.updateAttempt(userId, attempts[0].id, { score: 0.5, feedback: "close" });
    const quiz = await db.getQuiz(userId, first.id);
    const quizzes = await db.listQuizzes(userId, subjectId);
    const progress = await db.listProgress(userId, subjectId);

    const task = await db.addTask(userId, subjectId, {
      documentId: record.id,
      topic: "t",
      instructions: "i",
      checklist: ["a", "b"],
    });
    await db.updateTask(userId, task.id, { answer: "mine", status: "done" });
    const badStatus = await db.updateTask(userId, task.id, { status: "lost" }).catch((error) => error.name);
    const tasks = await db.listTasks(userId, subjectId);
    await db.deleteTask(userId, task.id);
    await db.deleteQuiz(userId, first.id);

    return {
      file,
      failed: [failed.status, failed.error],
      order: all.map((c) => c.text).join(),
      first: [all[0].filename, all[0].vector instanceof Float32Array, all[0].id === `${record.id}:0`],
      replaced: replaced.map((c) => c.text),
      otherModel,
      whileProcessing: whileProcessing.map((c) => c.text),
      processing: [ready.status, ready.error, ready.pages, ready.embedModel],
      chunk: [chunk.text, chunk.filename],
      missingChunk,
      subject: quiz.subject.name,
      questions: quiz.questions.map((q) => [q.prompt, q.position, q.filename, q.page]),
      attempts: quiz.attempts.map((a) => [a.score, a.feedback, a.userAnswer]),
      quizzes: quizzes.map((q) => [q.difficulty, q.questionCount]),
      progress: [progress.questions.length, progress.attempts.length],
      badStatus,
      tasks: tasks.map((t) => [t.answer, t.status, t.filename]),
      left: [(await db.listQuizzes(userId, subjectId)).length, (await db.listTasks(userId, subjectId)).length],
      after: await db.listProgress(userId, subjectId),
    };
  }, USER_KEY);

  expect(result).toEqual({
    file: "hello",
    failed: ["failed", "No model"],
    order: "c0,c1,c2,c3,c4,c5,c6,c7,c8,c9,c10,c11",
    first: ["a.txt", true, true],
    replaced: ["c0", "c1"],
    otherModel: [],
    // The index stays good while the file is being indexed again.
    whileProcessing: ["c0", "c1"],
    processing: ["processing", null, 1, "fake-embed"],
    chunk: ["c1", "a.txt"],
    missingChunk: null,
    subject: "Networks",
    questions: [
      ["1", 0, "a.txt", null],
      ["2", 1, null, null],
    ],
    attempts: [[0.5, "close", "u"]],
    quizzes: [
      ["hard", 0],
      ["easy", 2],
    ],
    progress: [2, 1],
    badStatus: "TypeError",
    tasks: [["mine", "done", "a.txt"]],
    left: [1, 0],
    after: { questions: [], attempts: [] },
  });
});

test("upgrading a version 1 database keeps its data", async ({ page }) => {
  // A page of the same origin that runs none of the app, so the database is not opened yet.
  await page.goto("/css/theme.css");
  await page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("study-partner", 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore("users", { keyPath: "id" }).createIndex("username", "username", { unique: true });
          db.createObjectStore("subjects", { keyPath: "id" }).createIndex("userId", "userId");
          db.createObjectStore("documents", { keyPath: "id" }).createIndex("subjectId", "subjectId");
          db.createObjectStore("files", { keyPath: "id" });
        };
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(["users", "subjects", "documents", "files"], "readwrite");
          tx.objectStore("users").add({ id: "u", username: "old", passwordHash: "h", salt: "s", createdAt: 1 });
          tx.objectStore("subjects").add({ id: "s", userId: "u", name: "Old subject", createdAt: 2 });
          tx.objectStore("documents").add({
            id: "d",
            subjectId: "s",
            filename: "old.txt",
            pages: null,
            status: "uploaded",
            embedModel: null,
            createdAt: 3,
          });
          tx.objectStore("files").add({ id: "d", blob: new Blob(["old text"]) });
          tx.onabort = () => reject(tx.error);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
  );

  const result = await page.evaluate(async () => {
    const db = await import("/js/db.js");
    const user = await db.getUserByUsername("old");
    const subjects = await db.listSubjects("u");
    const [listed] = await db.listDocuments("u", "s");
    const record = await db.getDocument("u", "d");
    const file = await (await db.getFile("u", "d")).text();
    await db.saveIndex("u", "d", { pages: 1, embedModel: "fake-embed", chunks: [{ page: null, text: "t", vector: [1] }] });
    const chunks = await db.listChunks("u", "s", { embedModel: "fake-embed" });
    const version = (await indexedDB.databases()).find((d) => d.name === "study-partner").version;
    return { user, subjects, listed, record, file, chunks: chunks.length, version };
  });

  const old = { id: "d", subjectId: "s", filename: "old.txt", pages: null, status: "uploaded", embedModel: null, createdAt: 3, error: null };
  expect(result).toEqual({
    user: { id: "u", username: "old", passwordHash: "h", salt: "s", createdAt: 1 },
    subjects: [{ id: "s", userId: "u", name: "Old subject", createdAt: 2 }],
    listed: old,
    record: old,
    file: "old text",
    chunks: 1,
    version: 2,
  });
});
