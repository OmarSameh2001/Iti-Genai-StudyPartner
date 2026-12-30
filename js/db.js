// All IndexedDB access. Every subject and document function takes the current
// user's id and checks ownership inside the same transaction as the change.

const DB_NAME = "study-partner";
const DB_VERSION = 1;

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
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("users", { keyPath: "id" }).createIndex("username", "username", { unique: true });
      db.createObjectStore("subjects", { keyPath: "id" }).createIndex("userId", "userId");
      db.createObjectStore("documents", { keyPath: "id" }).createIndex("subjectId", "subjectId");
      db.createObjectStore("files", { keyPath: "id" });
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
  return transact(["subjects", "documents", "files"], "readwrite", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    const documentIds = await done(stores.documents.index("subjectId").getAllKeys(subjectId));
    for (const id of documentIds) {
      stores.files.delete(id);
      stores.documents.delete(id);
    }
    await done(stores.subjects.delete(subjectId));
  });
}

/* ---------- Documents and their files ---------- */

/** The subject's documents, newest first. */
export async function listDocuments(userId, subjectId) {
  const documents = await transact(["subjects", "documents"], "readonly", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    return done(stores.documents.index("subjectId").getAll(subjectId));
  });
  return documents.sort((a, b) => b.createdAt - a.createdAt);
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
    createdAt: Date.now(),
  };
  return transact(["subjects", "documents", "files"], "readwrite", async (stores) => {
    await ownSubject(stores, userId, subjectId);
    stores.files.add({ id: record.id, blob });
    await done(stores.documents.add(record));
    return record;
  });
}

/** Removes the record and its file. */
export function deleteDocument(userId, documentId) {
  return transact(["subjects", "documents", "files"], "readwrite", async (stores) => {
    const record = await done(stores.documents.get(documentId));
    if (!record) throw new NotFoundError("File");
    await ownSubject(stores, userId, record.subjectId);
    stores.files.delete(documentId);
    await done(stores.documents.delete(documentId));
  });
}
