import { expect, test } from "@playwright/test";
import { FAKE_OLLAMA_URL, readStore, signInAs, useSettings } from "./helpers.js";

const fixture = (name) => `tests/fixtures/${name}`;
const textFile = (name, content = `notes about ${name}`) => ({ name, mimeType: "", buffer: Buffer.from(content) });
// Long enough for more than two batches of 16 parts.
const longText = Array.from({ length: 12_000 }, (_, i) => `word${i % 700}`).join(" ");

const upload = (page, files) => page.getByLabel("Upload files").setInputFiles(files);
const item = (page, name) =>
  page.getByRole("list", { name: "Files" }).getByRole("listitem").filter({ hasText: name });
const button = (page, name) => page.getByRole("button", { name, exact: true });
const progress = (page) => page.getByText(/^Indexing .+: /);
const chunkRecords = (page) => readStore(page, "chunks");
const statuses = async (page) =>
  Object.fromEntries((await readStore(page, "documents")).map((record) => [record.filename, record.status]));

async function openSubject(page) {
  await page.getByRole("link", { name: "Networks" }).click();
  await expect(page.getByLabel("Upload files")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await signInAs(page);
  await button(page, "Add subject").click();
  await page.getByRole("dialog").getByLabel("Subject name").fill("Networks");
  await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
  await openSubject(page);
});

/** The documents some tab is indexing right now. */
const indexLocks = (page) =>
  page.evaluate(async () =>
    (await navigator.locks.query()).held.map((lock) => lock.name).filter((name) => name.startsWith("study-partner:index:")),
  );

/** Holds back every embedding request, in all tabs, until it is released. */
async function holdEmbeds(page) {
  const sizes = []; // texts in each request
  const models = []; // the model each one asked for
  const held = [];
  let holding = true;
  await page.context().route("**/api/embed", async (route) => {
    const { input, model } = route.request().postDataJSON();
    sizes.push(input.length);
    models.push(model);
    if (holding) await new Promise((resolve) => held.push(resolve));
    await route.continue().catch(() => {}); // the app may have given up on it
  });
  return {
    sizes,
    models,
    waitFor: (count) => expect.poll(() => sizes.length).toBe(count),
    releaseOne: () => held.shift()(),
    releaseAll() {
      holding = false;
      for (const release of held.splice(0)) release();
    },
  };
}

/** Saves files without indexing them, then draws the tab again. */
async function addUnindexed(page, names) {
  await page.evaluate(async (filenames) => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
    const subjectId = location.hash.split("/")[2];
    for (const filename of filenames) {
      await db.addDocument(userId, subjectId, { filename, blob: new Blob([`notes about ${filename}`]) });
    }
  }, names);
  await page.reload();
}

test("indexes a text file as soon as it is uploaded", async ({ page }) => {
  const requests = [];
  page.on("request", (request) => requests.push(request.url()));
  await upload(page, [fixture("sample.txt"), fixture("sample.md")]);
  await expect(item(page, "sample.txt")).toContainText("Ready");
  await expect(item(page, "sample.md")).toContainText("Ready");
  await expect(item(page, "sample.txt")).not.toContainText("page");
  await expect(page.getByRole("status")).toHaveText("Uploaded 2 of 2 files.");
  await expect(progress(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /^Index/ })).toHaveCount(0);

  for (const record of await readStore(page, "documents")) {
    expect(record).toMatchObject({ status: "ready", pages: null, embedModel: "fake-embed", error: null });
  }
  const chunks = await chunkRecords(page);
  expect(chunks).toHaveLength(2);
  for (const chunk of chunks) expect(chunk.page).toBeNull();
  // PDF.js is loaded only for a PDF.
  expect(requests.filter((url) => url.includes("/vendor/pdfjs/"))).toEqual([]);
});

test("keeps the page numbers of a PDF, and deleting it leaves no chunks", async ({ page }) => {
  await upload(page, fixture("three-pages.pdf"));
  await expect(item(page, "three-pages.pdf")).toContainText("Ready, 3 pages");
  const chunks = (await chunkRecords(page)).sort((a, b) => a.page - b.page);
  expect(chunks.map((chunk) => [chunk.page, chunk.text])).toEqual([
    [1, "Routers forward packets between networks."],
    [3, "Switches forward frames inside one network."],
  ]);

  await button(page, "Delete three-pages.pdf").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No files yet.")).toBeVisible();
  expect(await chunkRecords(page)).toEqual([]);
});

// vendor/pdfjs/cmaps/ is not in git, so a fresh clone does not have it.
test("indexes English and Arabic PDFs without cmaps, and fails only the file that needs one", async ({ page }) => {
  const asked = [];
  await page.route("**/vendor/pdfjs/cmaps/**", (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 404, body: "Not found" });
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  // The last chosen is listed first, but indexing follows the order chosen.
  await upload(page, ["cmap.pdf", "three-pages.pdf", "arabic.pdf"].map(fixture));

  await expect(item(page, "three-pages.pdf")).toContainText("Ready, 3 pages");
  await expect(item(page, "arabic.pdf")).toContainText("Ready, 1 page");
  await expect(item(page, "cmap.pdf")).toContainText("Failed");
  await expect(item(page, "cmap.pdf")).toContainText("uses a font this app cannot read");
  await expect(progress(page)).toBeHidden();
  const texts = (await chunkRecords(page)).map((chunk) => chunk.text).sort();
  expect(texts).toEqual([
    "Routers forward packets between networks.",
    "Switches forward frames inside one network.",
    "\u0645\u0631\u062d\u0628\u0627",
  ]);
  // The one table asked for is looked for in the app itself, never elsewhere.
  expect(asked).toEqual([new URL("/vendor/pdfjs/cmaps/UniJIS-UCS2-H.bcmap", page.url()).href]);
  expect(errors).toEqual([]);
});

const broken = [
  ["a scanned PDF", fixture("sample.pdf"), "sample.pdf", "probably scanned"],
  ["a protected PDF", fixture("encrypted.pdf"), "encrypted.pdf", "protected by a password"],
  ["a damaged PDF", fixture("damaged.pdf"), "damaged.pdf", "damaged and cannot be read"],
  ["a text file with no text", textFile("blank.txt", " \n\n "), "blank.txt", "This file has no text."],
];

for (const [title, file, name, why] of broken) {
  test(`marks ${title} as failed and says why`, async ({ page }) => {
    await upload(page, file);
    await expect(item(page, name)).toContainText("Failed");
    await expect(item(page, name)).toContainText("Error: ");
    await expect(item(page, name)).toContainText(why);
    await expect(button(page, `Index ${name}`)).toBeVisible();
    const [record] = await readStore(page, "documents");
    expect(record.status).toBe("failed");
    expect(record.error).toContain(why);
    expect(await chunkRecords(page)).toEqual([]);
    await page.reload();
    await expect(item(page, name)).toContainText(why);
  });
}

test("embeds in batches, reports progress and saves nothing until the end", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, textFile("long.txt", longText));
  await embeds.waitFor(1);
  await expect(progress(page)).toHaveText(/^Indexing long\.txt: 0 of \d+ parts$/);
  const total = Number((await progress(page).textContent()).match(/of (\d+)/)[1]);
  expect(total).toBeGreaterThan(32);

  embeds.releaseOne();
  await expect(progress(page)).toHaveText(`Indexing long.txt: 16 of ${total} parts`);
  await expect(page.getByRole("progressbar", { name: "Indexing progress" })).toHaveAttribute("value", "16");
  await expect(item(page, "long.txt")).toContainText("Indexing");
  expect(await chunkRecords(page)).toEqual([]);
  expect(await statuses(page)).toEqual({ "long.txt": "processing" });
  // Closing the tab now warns.
  const warns = () => page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(await warns()).toBe(true);

  embeds.releaseAll();
  await expect(item(page, "long.txt")).toContainText("Ready");
  expect(await chunkRecords(page)).toHaveLength(total);
  expect(Math.max(...embeds.sizes)).toBe(16);
  expect(embeds.sizes.reduce((sum, size) => sum + size)).toBe(total);
  expect(await warns()).toBe(false);
});

test("indexes one file at a time and carries on while other pages are shown", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, [textFile("one.txt"), textFile("two.txt")]);
  await embeds.waitFor(1);
  await expect(item(page, "one.txt")).toContainText("Indexing");
  await expect(item(page, "two.txt")).toContainText("Waiting to be indexed");
  await expect(page.getByText("1 more waiting.")).toBeVisible();
  expect(await statuses(page)).toEqual({ "one.txt": "processing", "two.txt": "uploaded" });

  await page.getByRole("link", { name: "Back to subjects" }).click();
  await openSubject(page);
  await expect(progress(page)).toHaveText("Indexing one.txt: 0 of 1 parts");
  await page.getByRole("link", { name: "Back to subjects" }).click();
  embeds.releaseAll();
  await expect.poll(() => statuses(page)).toEqual({ "one.txt": "ready", "two.txt": "ready" });
  expect(embeds.sizes).toEqual([1, 1]);
  await openSubject(page);
  await expect(item(page, "two.txt")).toContainText("Ready");
});

test("cancelling leaves the files not indexed", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, [textFile("one.txt"), textFile("two.txt")]);
  await embeds.waitFor(1);
  await button(page, "Cancel indexing").click();
  await expect(item(page, "one.txt")).toContainText("Not indexed yet");
  await expect(item(page, "two.txt")).toContainText("Not indexed yet");
  await expect(button(page, "Cancel indexing")).toBeHidden();
  await expect(page.getByLabel("Upload files")).toBeFocused();
  embeds.releaseAll();
  expect(await statuses(page)).toEqual({ "one.txt": "uploaded", "two.txt": "uploaded" });
  expect(await chunkRecords(page)).toEqual([]);
  expect(embeds.sizes).toHaveLength(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("logging out stops indexing", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, [textFile("one.txt"), textFile("two.txt")]);
  await embeds.waitFor(1);
  const userId = await page.evaluate(() => localStorage.getItem("study-partner:user-id"));
  expect(await indexLocks(page)).toHaveLength(1);
  await button(page, "Log out").click();
  await expect(page.getByRole("heading", { level: 1, name: "Log in" })).toBeVisible();
  // Still held back, so only cancelling can have ended the job.
  await expect.poll(() => indexLocks(page)).toEqual([]);
  embeds.releaseAll();
  expect(embeds.sizes).toHaveLength(1);
  expect(await chunkRecords(page)).toEqual([]);

  await page.evaluate((id) => localStorage.setItem("study-partner:user-id", id), userId);
  await page.goto("/#/");
  await openSubject(page);
  await expect(item(page, "one.txt")).toContainText("Not indexed yet");
  await expect(item(page, "two.txt")).toContainText("Not indexed yet");
  await expect(button(page, "Index all")).toBeVisible();
  expect(embeds.sizes).toHaveLength(1);
});

const unavailable = [
  ["Ollama is unreachable", { baseUrl: "http://localhost:1" }, "Ollama is not reachable at http://localhost:1"],
  ["the model is missing", { embedModel: "absent-model" }, "ollama pull absent-model"],
];

for (const [title, settings, message] of unavailable) {
  test(`stops the queue and keeps the files when ${title}`, async ({ page }) => {
    await useSettings(page, settings);
    let requests = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/api/embed") && request.method() === "POST") requests += 1;
    });
    await upload(page, [textFile("one.txt"), textFile("two.txt")]);
    await expect(page.getByRole("alert")).toContainText(message);
    await expect(item(page, "one.txt")).toContainText("Not indexed yet");
    await expect(item(page, "two.txt")).toContainText("Not indexed yet");
    await expect(progress(page)).toBeHidden();
    expect(await statuses(page)).toEqual({ "one.txt": "uploaded", "two.txt": "uploaded" });
    expect(requests).toBe(1);

    await useSettings(page, { baseUrl: FAKE_OLLAMA_URL, embedModel: "fake-embed" });
    await button(page, "Index all").click();
    await expect(item(page, "one.txt")).toContainText("Ready");
    await expect(item(page, "two.txt")).toContainText("Ready");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
}

test("an error from Ollama about one file marks it failed", async ({ page }) => {
  await useSettings(page, { embedModel: "fake-embed-error" });
  await upload(page, textFile("one.txt"));
  await expect(item(page, "one.txt")).toContainText("Failed");
  await expect(item(page, "one.txt")).toContainText("Ollama reported an error: fake failure.");
});

test("offers Index for unindexed files, and Index all when there are several", async ({ page }) => {
  await addUnindexed(page, ["one.txt"]);
  await expect(item(page, "one.txt")).toContainText("Not indexed yet");
  await expect(button(page, "Index all")).toBeHidden();
  await addUnindexed(page, ["two.txt", "three.txt"]);
  await button(page, "Index one.txt").click();
  await expect(item(page, "one.txt")).toContainText("Ready");
  // The button that had the focus is gone; the row keeps it.
  await expect(button(page, "Delete one.txt")).toBeFocused();
  await expect(item(page, "two.txt")).toContainText("Not indexed yet");

  await button(page, "Index all").click();
  await expect(item(page, "two.txt")).toContainText("Ready");
  await expect(item(page, "three.txt")).toContainText("Ready");
  await expect(button(page, "Index all")).toBeHidden();
  await expect(page.getByLabel("Upload files")).toBeFocused();
});

test("status changes keep the focus and announce only the start and end of a file", async ({ page }) => {
  await page.evaluate(() => {
    window.announced = [];
    const region = document.querySelector('main p[aria-live="polite"]');
    new MutationObserver(() => window.announced.push(region.textContent)).observe(region, { childList: true });
  });
  const embeds = await holdEmbeds(page);
  await upload(page, textFile("long.txt", longText));
  await embeds.waitFor(1);
  await button(page, "Delete long.txt").focus();
  embeds.releaseAll();
  await expect(item(page, "long.txt")).toContainText("Ready");
  await expect(button(page, "Delete long.txt")).toBeFocused();
  expect(await page.evaluate(() => window.announced)).toEqual(["Indexing long.txt.", "long.txt is ready."]);
});

test("a file left as processing by a closed tab can be indexed again", async ({ page }) => {
  await addUnindexed(page, ["one.txt"]);
  await page.evaluate(async () => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem("study-partner:user-id");
    const [record] = await db.listDocuments(userId, location.hash.split("/")[2]);
    await db.setDocumentStatus(userId, record.id, { status: "processing" });
  });
  await page.reload();
  await expect(item(page, "one.txt")).toContainText("Not indexed yet");
  await button(page, "Index one.txt").click();
  await expect(item(page, "one.txt")).toContainText("Ready");
});

/** A second tab on the same subject. */
async function secondTab(page) {
  const other = await page.context().newPage();
  await other.goto(page.url());
  return other;
}

test("another tab shows the file as indexing, does not index it again, and follows it", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, textFile("one.txt"));
  await embeds.waitFor(1);
  const other = await secondTab(page);
  await expect(item(other, "one.txt")).toContainText("Indexing");
  await expect(button(other, "Index one.txt")).toBeHidden();
  embeds.releaseAll();
  await expect(item(other, "one.txt")).toContainText("Ready");
  expect(embeds.sizes).toEqual([1]);
});

test("closing the indexing tab frees the file in the other one", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, textFile("one.txt"));
  await embeds.waitFor(1);
  const other = await secondTab(page);
  await expect(item(other, "one.txt")).toContainText("Indexing");
  await page.close();
  await expect(item(other, "one.txt")).toContainText("Not indexed yet");
  await expect(button(other, "Index one.txt")).toBeVisible();
});

test("a file deleted while being indexed ends quietly and the next one follows", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error));
  const embeds = await holdEmbeds(page);
  await upload(page, [textFile("one.txt"), textFile("two.txt")]);
  await embeds.waitFor(1);
  await button(page, "Delete one.txt").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await embeds.waitFor(2);
  embeds.releaseAll();
  await expect(item(page, "two.txt")).toContainText("Ready");
  expect((await chunkRecords(page)).map((chunk) => chunk.text)).toEqual(["notes about two.txt"]);
  expect(await statuses(page)).toEqual({ "two.txt": "ready" });
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a file deleted in another tab while being indexed leaves no chunks", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, textFile("long.txt", longText));
  await embeds.waitFor(1);
  const other = await secondTab(page);
  await button(other, "Delete long.txt").click();
  await other.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(other.getByText("No files yet.")).toBeVisible();
  embeds.releaseAll();
  await expect(page.getByText("No files yet.")).toBeVisible();
  await expect(progress(page)).toBeHidden();
  expect(embeds.sizes).toHaveLength(1);
  expect(await chunkRecords(page)).toEqual([]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("says when a file was indexed with another model, and indexes it again", async ({ page }) => {
  await upload(page, textFile("one.txt"));
  await expect(item(page, "one.txt")).toContainText("Ready");

  await button(page, "Settings").click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByLabel("Embedding model").fill("bge-m3");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(item(page, "one.txt")).toContainText("Needs indexing again");
  await expect(item(page, "one.txt")).toContainText("Indexed with the embedding model fake-embed");

  await button(page, "Index again one.txt").click();
  await expect(item(page, "one.txt")).toContainText("Ready");
  const [record] = await readStore(page, "documents");
  expect(record.embedModel).toBe("bge-m3");
  expect(await chunkRecords(page)).toHaveLength(1);
});

test("indexes a file uploaded by the Day 1 app", async ({ page }) => {
  // A page of this origin that runs none of the app, to build a version 1 database.
  await page.goto("/css/theme.css");
  await page.evaluate(async () => {
    const request = (r) =>
      new Promise((resolve, reject) => {
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    await request(indexedDB.deleteDatabase("study-partner"));
    const open = indexedDB.open("study-partner", 1);
    open.onupgradeneeded = () => {
      const create = (name, index, options) => {
        const store = open.result.createObjectStore(name, { keyPath: "id" });
        if (index) store.createIndex(index, index, options);
      };
      create("users", "username", { unique: true });
      create("subjects", "userId");
      create("documents", "subjectId");
      create("files");
    };
    const db = await request(open);
    const tx = db.transaction(["users", "subjects", "documents", "files"], "readwrite");
    tx.objectStore("users").add({ id: "u1", username: "old", passwordHash: "x", salt: "x", createdAt: 1 });
    tx.objectStore("subjects").add({ id: "s1", userId: "u1", name: "Old", createdAt: 1 });
    tx.objectStore("documents").add({
      id: "d1", subjectId: "s1", filename: "day1.txt", pages: null, status: "uploaded", embedModel: null, createdAt: 1,
    });
    tx.objectStore("files").add({ id: "d1", blob: new Blob(["written on the first day"]) });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    db.close();
    localStorage.setItem("study-partner:user-id", "u1");
  });
  await page.goto("/#/subjects/s1/material");
  await expect(item(page, "day1.txt")).toContainText("Not indexed yet");
  await button(page, "Index day1.txt").click();
  await expect(item(page, "day1.txt")).toContainText("Ready");
  expect((await chunkRecords(page)).map((chunk) => chunk.text)).toEqual(["written on the first day"]);
});

const notUtf8 = "This file is not UTF-8 text. Save it as UTF-8 and upload it again.";
const utf16le = (text) => Buffer.from(`\ufeff${text}`, "utf16le");
const bytes = (name, buffer) => ({ name, mimeType: "", buffer });

test("reads UTF-16 with a byte order mark and UTF-8 with one", async ({ page }) => {
  const text = "Ethernet \u0634\u0628\u0643\u0629 caf\u00e9";
  await upload(page, [
    bytes("le.txt", utf16le(text)),
    bytes("be.txt", utf16le(text).swap16()),
    bytes("bom.txt", Buffer.from(`\ufeff${text}`)),
  ]);
  for (const name of ["le.txt", "be.txt", "bom.txt"]) await expect(item(page, name)).toContainText("Ready");
  expect((await chunkRecords(page)).map((chunk) => chunk.text)).toEqual([text, text, text]);
});

const otherEncodings = [
  // "marhaba" in windows-1256.
  ["windows-1256 text", Buffer.from([0xe3, 0xd1, 0xcd, 0xc8, 0xc7])],
  ["UTF-16 without a byte order mark", Buffer.from("plain words", "utf16le")],
];

for (const [title, buffer] of otherEncodings) {
  test(`refuses to index ${title} as garbage`, async ({ page }) => {
    await upload(page, bytes("other.txt", buffer));
    await expect(item(page, "other.txt")).toContainText("Failed");
    await expect(item(page, "other.txt")).toContainText(notUtf8);
    expect(await chunkRecords(page)).toEqual([]);
  });
}

test("a failed second indexing keeps the good index and stops the queue", async ({ page }) => {
  await upload(page, [textFile("one.txt"), textFile("two.txt")]);
  await expect(item(page, "one.txt")).toContainText("Ready");
  await expect(item(page, "two.txt")).toContainText("Ready");
  const before = await chunkRecords(page);

  await useSettings(page, { embedModel: "fake-embed-error" });
  await page.reload();
  await button(page, "Index all").click();
  await expect(page.getByRole("alert")).toContainText("was not indexed again. Ollama reported an error: fake failure.");
  await expect(progress(page)).toBeHidden();
  expect(await statuses(page)).toEqual({ "one.txt": "ready", "two.txt": "ready" });
  for (const record of await readStore(page, "documents")) expect(record.embedModel).toBe("fake-embed");
  expect(await chunkRecords(page)).toEqual(before);
  await expect(item(page, "one.txt")).toContainText("Needs indexing again");
});

/** Makes saving a finished index fail as a full disk would. */
const fillStorage = (page) =>
  page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, ...rest) {
      if (this.name === "documents" && value.status === "ready") {
        window.fullOnce = (window.fullOnce ?? 0) + 1;
        if (window.fullOnce === 1) throw new DOMException("full", "QuotaExceededError");
      }
      return put.call(this, value, ...rest);
    };
  });

test("storage that fills up while saving the index leaves no chunks", async ({ page }) => {
  await fillStorage(page);
  await upload(page, textFile("one.txt"));
  await expect(item(page, "one.txt")).toContainText("Failed");
  await expect(item(page, "one.txt")).toContainText("Browser storage is full.");
  expect(await chunkRecords(page)).toEqual([]);
});

test("cancelling while a PDF is being read takes effect at once", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let asked = false;
  await page.context().route("**/pdf.worker.min.mjs", async (route) => {
    asked = true;
    await gate;
    await route.continue().catch(() => {});
  });
  const embeds = await holdEmbeds(page);
  await upload(page, fixture("three-pages.pdf"));
  await expect.poll(() => asked).toBe(true);
  await expect(progress(page)).toHaveText("Indexing three-pages.pdf: reading the file");
  await button(page, "Cancel indexing").click();
  await expect(item(page, "three-pages.pdf")).toContainText("Not indexed yet");
  await expect.poll(() => indexLocks(page)).toEqual([]);
  release();
  expect(await statuses(page)).toEqual({ "three-pages.pdf": "uploaded" });
  expect(embeds.sizes).toEqual([]);
});

test("Ollama going away after the first batch leaves nothing half-saved", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/embed", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    requests += 1;
    return requests === 1 ? route.continue() : route.abort("connectionrefused");
  });
  await upload(page, textFile("long.txt", longText));
  await expect(page.getByRole("alert")).toContainText("Ollama is not reachable");
  await expect(item(page, "long.txt")).toContainText("Not indexed yet");
  expect(requests).toBe(2);
  expect(await chunkRecords(page)).toEqual([]);
});

test("changing the embedding model part way starts the file again with it", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await upload(page, textFile("long.txt", longText));
  await embeds.waitFor(1);
  const total = Number((await progress(page).textContent()).match(/of (\d+)/)[1]);
  await useSettings(page, { embedModel: "bge-m3" });
  embeds.releaseAll();
  await expect(item(page, "long.txt")).toContainText("Ready");
  const [first, ...rest] = embeds.models;
  expect(first).toBe("fake-embed");
  expect(new Set(rest)).toEqual(new Set(["bge-m3"]));
  expect(embeds.sizes.slice(1).reduce((sum, size) => sum + size)).toBe(total);
  expect((await readStore(page, "documents"))[0].embedModel).toBe("bge-m3");
  expect(await chunkRecords(page)).toHaveLength(total);
});

// No time limit, so the machine's speed does not matter: a message posted as the
// chunking begins can only arrive before it ends if the chunking lets it in.
test("a large text file can be cancelled while it is still being cut into parts", async ({ page }) => {
  const embeds = await holdEmbeds(page);
  await page.evaluate(async () => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem("study-partner:user-id");
    const text = "routers forward packets between networks. ".repeat(100_000); // 4 MB
    await db.addDocument(userId, location.hash.split("/")[2], { filename: "huge.txt", blob: new Blob([text]) });
  });
  await page.reload();
  await expect(button(page, "Index huge.txt")).toBeVisible();
  await page.evaluate(() => {
    const decode = TextDecoder.prototype.decode;
    TextDecoder.prototype.decode = function (input, ...rest) {
      // The file has been read: chunking comes next.
      if (input?.byteLength > 1_000_000) {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => {
          const lines = [...document.querySelectorAll("main p")].map((line) => line.textContent);
          window.progressAtCancel = lines.find((line) => line.startsWith("Indexing huge.txt: "));
          [...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel indexing").click();
        };
        port2.postMessage(null);
      }
      return decode.call(this, input, ...rest);
    };
  });
  await button(page, "Index huge.txt").click();
  await expect.poll(() => page.evaluate(() => window.progressAtCancel)).toBeTruthy();
  // "0 of N parts" here would mean the whole file was cut up before Cancel got a turn.
  expect(await page.evaluate(() => window.progressAtCancel)).toBe("Indexing huge.txt: reading the file");
  await expect(item(page, "huge.txt")).toContainText("Not indexed yet");
  await expect.poll(() => indexLocks(page)).toEqual([]);
  expect(embeds.sizes).toEqual([]);
});

test("joins words hyphenated at the end of a PDF line", async ({ page }) => {
  await upload(page, fixture("hyphen.pdf"));
  await expect(item(page, "hyphen.pdf")).toContainText("Ready, 1 page");
  const [chunk] = await chunkRecords(page);
  expect(chunk.text).toBe("Routers connect networks, and so does Wi-\nFi.");
});
