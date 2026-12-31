// All IndexedDB access. Every subject and document function takes the current
// user's id and checks ownership inside the same transaction as the change.

const DB_NAME = "study-partner";
const DB_VERSION = 2;
// Every store holding something that belongs to a subject, besides `subjects`.
const CONTENT = ["documents", "files", "chunks", "quizzes", "questions", "attempts", "tasks"];

export class NotFoundError extends Error {
  constructor(what) {
    super(`${what} not found.`);
    this.name = "NotFoundError";
  }
}

let opening = null;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      const create = (name, ...indexes) => {
        const store = db.createObjectStore(name, { keyPath: "id" });
        for (const index of indexes) store.createIndex(index, index);
        return store;
      };
      // Each step only adds, so existing data stays as it is.
      if (oldVersion < 1) {
        create("users").createIndex("username", "username", { unique: true });
        create("subjects", "userId");
        create("documents", "subjectId");
        create("files");
      }
      if (oldVersion < 2) {
        create("chunks", "subjectId", "documentId");
        create("quizzes", "subjectId");
        create("questions", "subjectId", "quizId", "documentId");
        create("attempts", "subjectId", "questionId");
        create("tasks", "subjectId", "documentId");
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Let another tab upgrade the database; the next call here reopens it.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      db.onclose = () => {
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

/** Turns an IndexedDB request into a promise. */
function done(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Runs `work` in one transaction and resolves with its result once the data is
 * committed. If `work` throws, everything it did is undone. `work` may only
 * await done(), because a transaction ends when it has nothing left to do.
 */
async function transact(storeNames, mode, work) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, mode);
    const stores = Object.fromEntries(storeNames.map((name) => [name, tx.objectStore(name)]));
    let result;
    let failure;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure ?? tx.error);
    work(stores).then(
      (value) => {
        result = value;
      },
      (error) => {
        failure = error;
        try {
          tx.abort();
        } catch {
          reject(error); // already aborted by the failed request
        }
      },
    );
  });
}

async function ownSubject(stores, userId, subjectId) {
  const subject = await done(stores.subjects.get(subjectId));
  if (!subject || subject.userId !== userId) throw new NotFoundError("Subject");
  return subject;
}

/** A record of a store whose records carry a subjectId, checked through that subject. */
async function ownRecord(stores, userId, storeName, id, what) {
  const record = await done(stores[storeName].get(id));
  if (!record) throw new NotFoundError(what);
  await ownSubject(stores, userId, record.subjectId);
  return record;
}

const ownDocument = (stores, userId, id) => ownRecord(stores, userId, "documents", id, "File");
const ownQuiz = (stores, userId, id) => ownRecord(stores, userId, "quizzes", id, "Quiz");

/** A new question or task may name a file, which must still be there and in the same subject. */
async function requireDocument(stores, documentId, subjectId) {
  if (!documentId) return;
  const record = await done(stores.documents.get(documentId));
  if (record?.subjectId !== subjectId) throw new NotFoundError("File");
}

const allBy = (store, index, key) => done(store.index(index).getAll(key));
const keysBy = (store, index, key) => done(store.index(index).getAllKeys(key));

async function deleteBy(store, index, key) {
  for (const id of await keysBy(store, index, key)) store.delete(id);
}

/** Removes questions and every attempt at them. */
async function deleteQuestions(stores, questions) {
  for (const { id } of questions) {
    await deleteBy(stores.attempts, "questionId", id);
    stores.questions.delete(id);
  }
}

/** Documents saved by version 1 have no `error` field. */
const withError = (record) => ({ ...record, error: record.error ?? null });

/** Asks the browser not to clear our data when the disk is full. Best effort. */
export async function keepStorage() {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/* ---------- Users ---------- */

/** Rejects with a ConstraintError when the username is taken. */
export function addUser({ username, passwordHash, salt }) {
  const user = { id: crypto.randomUUID(), username, passwordHash, salt, createdAt: Date.now() };
  return transact(["users"], "readwrite", async ({ users }) => {
    await done(users.add(user));
    return user;
  });
}

export function getUser(id) {
  return transact(["users"], "readonly", async ({ users }) => (await done(users.get(id))) ?? null);
}

export function getUserByUsername(username) {
  return transact(
    ["users"],
    "readonly",
    async ({ users }) => (await done(users.index("username").get(username))) ?? null,
  );
}

/* ---------- Subjects ---------- */

/** The user's subjects, by name. */
export async function listSubjects(userId) {
  const subjects = await transact(["subjects"], "readonly", (stores) =>
    done(stores.subjects.index("userId").getAll(userId)),
  );
  return subjects.sort((a, b) => a.name.localeCompare(b.name));
}

export function getSubject(userId, subjectId) {
  return transact(["subjects"], "readonly", (stores) => ownSubject(stores, userId, subjectId));
}

export function addSubject(userId, name) {
  const subject = { id: crypto.randomUUID(), userId, name: name.trim(), createdAt: Date.now() };
  return transact(["subjects"], "readwrite", async ({ subjects }) => {
    await done(subjects.add(subject));
    return subject;
  });
}

export function renameSubject(userId, subjectId, name) {
  return transact(["subjects"], "readwrite", async (stores) => {
    const subject = await ownSubject(stores, userId, subjectId);
    subject.name = name.trim();
    await done(stores.subjects.put(subject));
    return subject;
  });
}

/** Removes the subject and everything that belongs to it. */
export function deleteSubject(userId, subjectId) {
  return transact(["subjects", ...CONTENT], "readwrite", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    for (const id of await keysBy(stores.documents, "subjectId", subjectId)) stores.files.delete(id);
    for (const name of CONTENT) {
      if (name !== "files") await deleteBy(stores[name], "subjectId", subjectId);
    }
    await done(stores.subjects.delete(subjectId));
  });
}

/**
 * What the subjects page shows about each of the user's subjects, read in one
 * go: a Map of subject id to { files, tasks, questions, attempts }.
 */
export function listSubjectStats(userId) {
  const names = ["subjects", "documents", "questions", "attempts", "tasks"];
  return transact(names, "readonly", async (stores) => {
    const ids = await done(stores.subjects.index("userId").getAllKeys(userId));
    const entries = ids.map(async (id) => {
      const [files, tasks, questions, attempts] = await Promise.all([
        done(stores.documents.index("subjectId").count(id)),
        allBy(stores.tasks, "subjectId", id),
        allBy(stores.questions, "subjectId", id),
        allBy(stores.attempts, "subjectId", id),
      ]);
      return [id, { files, tasks, questions, attempts }];
    });
    return new Map(await Promise.all(entries));
  });
}

/* ---------- Documents and their files ---------- */

/** The subject's documents, newest first. */
export async function listDocuments(userId, subjectId) {
  const documents = await transact(["subjects", "documents"], "readonly", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    return done(stores.documents.index("subjectId").getAll(subjectId));
  });
  return documents.map(withError).sort((a, b) => b.createdAt - a.createdAt);
}

/** Saves the record and the file together, or neither. */
export function addDocument(userId, subjectId, { filename, blob }) {
  const record = {
    id: crypto.randomUUID(),
    subjectId,
    filename,
    pages: null, // known once the file is indexed
    status: "uploaded",
    embedModel: null,
    error: null, // why indexing failed
    createdAt: Date.now(),
  };
  return transact(["subjects", "documents", "files"], "readwrite", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    stores.files.add({ id: record.id, blob });
    await done(stores.documents.add(record));
    return record;
  });
}

export function getDocument(userId, documentId) {
  return transact(["subjects", "documents"], "readonly", async (stores) =>
    withError(await ownDocument(stores, userId, documentId)),
  );
}

export function getFile(userId, documentId) {
  return transact(["subjects", "documents", "files"], "readonly", async (stores) => {
    await ownDocument(stores, userId, documentId);
    const file = await done(stores.files.get(documentId));
    if (!file) throw new NotFoundError("File");
    return file.blob;
  });
}

export function setDocumentStatus(userId, documentId, { status, error = null }) {
  return transact(["subjects", "documents"], "readwrite", async (stores) => {
    const record = { ...(await ownDocument(stores, userId, documentId)), status, error };
    await done(stores.documents.put(record));
    return record;
  });
}

/** Removes the record, its file and everything made from it. */
export function deleteDocument(userId, documentId) {
  return transact(["subjects", ...CONTENT], "readwrite", async (stores) => {
    await ownDocument(stores, userId, documentId);
    await deleteBy(stores.chunks, "documentId", documentId);
    await deleteBy(stores.tasks, "documentId", documentId);
    const questions = await allBy(stores.questions, "documentId", documentId);
    await deleteQuestions(stores, questions);
    // Only quizzes that lost a question: a new one may still be waiting for its first.
    for (const quizId of new Set(questions.map((question) => question.quizId))) {
      if ((await done(stores.questions.index("quizId").count(quizId))) === 0) stores.quizzes.delete(quizId);
    }
    stores.files.delete(documentId);
    await done(stores.documents.delete(documentId));
  });
}

/* ---------- Chunks ---------- */

/** Replaces the document's chunks and marks it ready, all or nothing. */
export function saveIndex(userId, documentId, { pages, embedModel, chunks }) {
  return transact(["subjects", "documents", "chunks"], "readwrite", async (stores) => {
    const record = await ownDocument(stores, userId, documentId);
    await deleteBy(stores.chunks, "documentId", documentId);
    chunks.forEach(({ page, text, vector }, index) => {
      stores.chunks.add({
        id: `${documentId}:${index}`,
        subjectId: record.subjectId,
        documentId,
        page,
        text,
        vector: Float32Array.from(vector),
      });
    });
    const ready = { ...record, pages, embedModel, status: "ready", error: null };
    await done(stores.documents.put(ready));
    return ready;
  });
}

const chunkIndex = (chunk) => Number(chunk.id.slice(chunk.id.lastIndexOf(":") + 1));

/**
 * Chunks of the subject's files that were indexed with `embedModel`, each with
 * its filename. The status does not matter: an index is saved whole or not at
 * all, so it stays good while the file is being indexed again.
 */
export function listChunks(userId, subjectId, { embedModel }) {
  return transact(["subjects", "documents", "chunks"], "readonly", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    const documents = await allBy(stores.documents, "subjectId", subjectId);
    const names = new Map(
      documents
        .filter((record) => record.embedModel === embedModel)
        .map((record) => [record.id, record.filename]),
    );
    const chunks = await allBy(stores.chunks, "subjectId", subjectId);
    return chunks
      .filter((chunk) => names.has(chunk.documentId))
      .sort((a, b) => a.documentId.localeCompare(b.documentId) || chunkIndex(a) - chunkIndex(b))
      .map((chunk) => ({ ...chunk, filename: names.get(chunk.documentId) }));
  });
}

/** Null when there is no such chunk for this user, for example after its file was deleted. */
export function getChunk(userId, chunkId) {
  return transact(["subjects", "documents", "chunks"], "readonly", async (stores) => {
    const chunk = await done(stores.chunks.get(chunkId));
    if (!chunk) return null;
    const subject = await done(stores.subjects.get(chunk.subjectId));
    if (subject?.userId !== userId) return null;
    const record = await done(stores.documents.get(chunk.documentId));
    return { ...chunk, filename: record.filename };
  });
}

/* ---------- Quizzes ---------- */

export function addQuiz(userId, subjectId, { difficulty }) {
  const quiz = { id: crypto.randomUUID(), subjectId, difficulty, createdAt: Date.now() };
  return transact(["subjects", "quizzes"], "readwrite", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    await done(stores.quizzes.add(quiz));
    return quiz;
  });
}

/** Adds the next question. `documentId` and `chunkId` are empty when not from material. */
export function addQuestion(userId, quizId, { type, topic, prompt, options, answer, explanation, documentId, chunkId }) {
  return transact(["subjects", "documents", "quizzes", "questions"], "readwrite", async (stores) => {
    const { subjectId } = await ownQuiz(stores, userId, quizId);
    await requireDocument(stores, documentId, subjectId);
    const others = await allBy(stores.questions, "quizId", quizId);
    const question = {
      id: crypto.randomUUID(),
      subjectId,
      quizId,
      documentId: documentId || null,
      chunkId: chunkId || null,
      position: others.reduce((next, other) => Math.max(next, other.position + 1), 0),
      type,
      topic,
      prompt,
      options,
      answer,
      explanation,
    };
    await done(stores.questions.add(question));
    return question;
  });
}

export function getQuiz(userId, quizId) {
  const names = ["subjects", "documents", "chunks", "quizzes", "questions", "attempts"];
  return transact(names, "readonly", async (stores) => {
    const quiz = await ownQuiz(stores, userId, quizId);
    const subject = await done(stores.subjects.get(quiz.subjectId));
    const questions = await allBy(stores.questions, "quizId", quizId);
    questions.sort((a, b) => a.position - b.position);
    const attempts = [];
    for (const question of questions) {
      const record = question.documentId && (await done(stores.documents.get(question.documentId)));
      const chunk = question.chunkId && (await done(stores.chunks.get(question.chunkId)));
      question.filename = record?.filename ?? null;
      question.page = chunk?.page ?? null;
      attempts.push(...(await allBy(stores.attempts, "questionId", question.id)));
    }
    attempts.sort((a, b) => a.createdAt - b.createdAt);
    return { quiz, subject, questions, attempts };
  });
}

/** The subject's quizzes, newest first. */
export function listQuizzes(userId, subjectId) {
  return transact(["subjects", "quizzes", "questions"], "readonly", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    const quizzes = await allBy(stores.quizzes, "subjectId", subjectId);
    for (const quiz of quizzes) {
      quiz.questionCount = await done(stores.questions.index("quizId").count(quiz.id));
    }
    return quizzes.sort((a, b) => b.createdAt - a.createdAt);
  });
}

export function deleteQuiz(userId, quizId) {
  return transact(["subjects", "quizzes", "questions", "attempts"], "readwrite", async (stores) => {
    await ownQuiz(stores, userId, quizId);
    await deleteQuestions(stores, await allBy(stores.questions, "quizId", quizId));
    await done(stores.quizzes.delete(quizId));
  });
}

/* ---------- Attempts and progress ---------- */

/** Saves one run through a quiz. A null score means not graded. */
export function addAttempts(userId, quizId, answers) {
  const createdAt = Date.now(); // shared, so the run can be told apart from others
  return transact(["subjects", "quizzes", "questions", "attempts"], "readwrite", async (stores) => {
    const { subjectId } = await ownQuiz(stores, userId, quizId);
    const questionIds = new Set(await keysBy(stores.questions, "quizId", quizId));
    const attempts = answers.map(({ questionId, userAnswer, score = null, feedback = "" }) => {
      if (!questionIds.has(questionId)) throw new NotFoundError("Question");
      return { id: crypto.randomUUID(), subjectId, questionId, userAnswer, score, feedback, createdAt };
    });
    for (const attempt of attempts) await done(stores.attempts.add(attempt));
    return attempts;
  });
}

export function updateAttempt(userId, attemptId, { score, feedback }) {
  return transact(["subjects", "attempts"], "readwrite", async (stores) => {
    const attempt = await ownRecord(stores, userId, "attempts", attemptId, "Answer");
    if (score !== undefined) attempt.score = score;
    if (feedback !== undefined) attempt.feedback = feedback;
    await done(stores.attempts.put(attempt));
    return attempt;
  });
}

export function listProgress(userId, subjectId) {
  return transact(["subjects", "questions", "attempts"], "readonly", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    const questions = await allBy(stores.questions, "subjectId", subjectId);
    const attempts = await allBy(stores.attempts, "subjectId", subjectId);
    return { questions, attempts };
  });
}

/* ---------- Tasks ---------- */

export function addTask(userId, subjectId, { documentId, topic, instructions, checklist }) {
  const task = {
    id: crypto.randomUUID(),
    subjectId,
    documentId: documentId || null,
    topic,
    instructions,
    checklist,
    answer: "",
    status: "open",
    createdAt: Date.now(),
  };
  return transact(["subjects", "documents", "tasks"], "readwrite", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    await requireDocument(stores, documentId, subjectId);
    await done(stores.tasks.add(task));
    return task;
  });
}

/** The subject's tasks, newest first, each with its filename or null. */
export function listTasks(userId, subjectId) {
  return transact(["subjects", "documents", "tasks"], "readonly", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    const documents = await allBy(stores.documents, "subjectId", subjectId);
    const names = new Map(documents.map((record) => [record.id, record.filename]));
    const tasks = await allBy(stores.tasks, "subjectId", subjectId);
    return tasks
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((task) => ({ ...task, filename: names.get(task.documentId) ?? null }));
  });
}

export function updateTask(userId, taskId, { answer, status }) {
  return transact(["subjects", "tasks"], "readwrite", async (stores) => {
    const task = await ownRecord(stores, userId, "tasks", taskId, "Task");
    if (answer !== undefined) task.answer = answer;
    if (status !== undefined) {
      if (status !== "open" && status !== "done") throw new TypeError(`Unknown task status: ${status}`);
      task.status = status;
    }
    await done(stores.tasks.put(task));
    return task;
  });
}

export function deleteTask(userId, taskId) {
  return transact(["subjects", "tasks"], "readwrite", async (stores) => {
    await ownRecord(stores, userId, "tasks", taskId, "Task");
    await done(stores.tasks.delete(taskId));
  });
}
