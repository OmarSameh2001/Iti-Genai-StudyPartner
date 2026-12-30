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
