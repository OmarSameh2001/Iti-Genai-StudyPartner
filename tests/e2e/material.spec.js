import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { readStore, signInAs } from "./helpers.js";

const samples = ["sample.pdf", "sample.txt", "sample.md"];
const fixture = (name) => `tests/fixtures/${name}`;
const upload = (page, files) => page.getByLabel("Upload files").setInputFiles(files);
const deleteButton = (page, name) => page.getByRole("button", { name: `Delete ${name}`, exact: true });
const textFile = (name, content = "hello") => ({ name, mimeType: "", buffer: Buffer.from(content) });

/** The bytes of each stored file, by filename. */
function storedFiles(page) {
  return page.evaluate(async () => {
    const open = indexedDB.open("study-partner");
    const request = (r) => new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const db = await request(open);
    const tx = db.transaction(["documents", "files"]);
    const [documents, files] = await Promise.all(
      ["documents", "files"].map((name) => request(tx.objectStore(name).getAll())),
    );
    db.close();
    const entries = files.map(async ({ id, blob }) => [
      documents.find((record) => record.id === id)?.filename,
      [...new Uint8Array(await blob.arrayBuffer())],
    ]);
    return Object.fromEntries(await Promise.all(entries));
  });
}

test.beforeEach(async ({ page }) => {
  await signInAs(page);
  await page.getByRole("button", { name: "Add subject" }).click();
  await page.getByRole("dialog").getByLabel("Subject name").fill("Networks");
  await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("link", { name: "Networks" }).click();
  await expect(page.getByText("No files yet.")).toBeVisible();
});

test("uploads PDF, TXT and MD files that survive a reload", async ({ page }) => {
  await expect(page.getByText("up to 20 MB")).toBeVisible();
  await upload(page, samples.map(fixture));
  await expect(page.getByRole("status")).toHaveText("Uploaded 3 of 3 files.");
  await expect(page.getByLabel("Upload files")).toHaveValue("");
  const items = page.getByRole("list", { name: "Files" }).getByRole("listitem");
  // Indexing starts by itself; sample.pdf is a blank page.
  const outcomes = { "sample.pdf": "Failed", "sample.txt": "Ready", "sample.md": "Ready" };
  const expectOutcomes = async () => {
    for (const name of samples) await expect(items.filter({ hasText: name })).toContainText(outcomes[name]);
  };
  await expectOutcomes();
  await page.reload();
  await expect(items).toHaveCount(3);
  for (const name of samples) await expect(items.filter({ hasText: name })).toContainText("Added ");
  await expectOutcomes();
  const stored = await storedFiles(page);
  for (const name of samples) {
    expect(stored[name], name).toEqual([...readFileSync(fixture(name))]);
  }
});

const refused = [
  ["a wrong type", () => textFile("notes.docx"), "Only PDF, TXT and MD files"],
  ["a fake PDF", () => textFile("fake.pdf"), "not a valid PDF"],
  ["an empty file", () => textFile("empty.txt", ""), "is empty"],
  [
    "a file over 20 MB",
    () => ({ name: "big.txt", mimeType: "", buffer: Buffer.alloc(20 * 1024 * 1024 + 1, "a") }),
    "larger than 20 MB",
  ],
];

for (const [title, makeFile, reason] of refused) {
  test(`refuses ${title}`, async ({ page }) => {
    const file = makeFile();
    await upload(page, file);
    await expect(page.getByRole("alert")).toContainText(`${file.name} was not uploaded.`);
    await expect(page.getByRole("alert")).toContainText(reason);
    await expect(page.getByLabel("Upload files")).toBeEnabled();
    expect(await readStore(page, "documents")).toEqual([]);
    expect(await readStore(page, "files")).toEqual([]);
  });
}

test("stores the valid files of a mixed batch and names the refused ones", async ({ page }) => {
  await upload(page, [textFile("good.txt"), textFile("bad.exe"), textFile("fake.pdf"), textFile("also-good.md")]);
  await expect(page.getByRole("status")).toHaveText("Uploaded 2 of 4 files.");
  await expect(page.getByRole("alert")).toHaveCount(2);
  await expect(page.getByRole("alert").filter({ hasText: "bad.exe" })).toContainText("Only PDF");
  await expect(page.getByRole("alert").filter({ hasText: "fake.pdf" })).toContainText("not a valid PDF");
  expect(Object.keys(await storedFiles(page)).sort()).toEqual(["also-good.md", "good.txt"]);
});

test("the same file can be chosen again", async ({ page }) => {
  await upload(page, fixture("sample.txt"));
  await expect(deleteButton(page, "sample.txt")).toHaveCount(1);
  await upload(page, fixture("sample.txt"));
  await expect(deleteButton(page, "sample.txt")).toHaveCount(2);
});

test("deletes a file and its record only after confirming", async ({ page }) => {
  await upload(page, [fixture("sample.txt"), fixture("sample.md")]);
  await deleteButton(page, "sample.txt").click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(deleteButton(page, "sample.txt")).toBeVisible();
  expect(await readStore(page, "files")).toHaveLength(2);

  await deleteButton(page, "sample.txt").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(deleteButton(page, "sample.txt")).toHaveCount(0);
  await expect(deleteButton(page, "sample.md")).toBeFocused();
  expect(Object.keys(await storedFiles(page))).toEqual(["sample.md"]);
  expect(await readStore(page, "documents")).toHaveLength(1);

  await deleteButton(page, "sample.md").click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No files yet.")).toBeVisible();
  await expect(page.getByLabel("Upload files")).toBeFocused();
  expect(await readStore(page, "files")).toEqual([]);
});

test("says when browser storage is full", async ({ page }) => {
  await page.evaluate(() => {
    IDBObjectStore.prototype.add = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await upload(page, fixture("sample.txt"));
  await expect(page.getByRole("alert")).toContainText("Browser storage is full.");
  expect(await readStore(page, "documents")).toEqual([]);
});

/** Holds back the second file read until the returned function is called. */
async function holdSecondFile(page) {
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    const gate = new Promise((resolve) => (window.releaseFile = resolve));
    let reads = 0;
    Blob.prototype.arrayBuffer = async function (...args) {
      if (++reads === 2) await gate;
      return read.apply(this, args);
    };
  });
  return () => page.evaluate(() => window.releaseFile());
}

const batch = () => [textFile("bad.exe"), textFile("second.txt"), textFile("third.txt")];
const leave = (page) => page.getByRole("link", { name: "Back to subjects" }).click();
const comeBack = (page) => page.getByRole("link", { name: "Networks" }).click();

async function expectBatchShown(page) {
  await expect(deleteButton(page, "second.txt")).toBeVisible();
  await expect(deleteButton(page, "third.txt")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByRole("alert")).toContainText("bad.exe was not uploaded.");
}

test("coming back during an upload shows every file and refusal when it finishes", async ({ page }) => {
  const release = await holdSecondFile(page);
  await upload(page, batch());
  await expect(page.getByRole("alert")).toContainText("bad.exe");
  await leave(page);
  await comeBack(page);
  await expect(page.getByText("No files yet.")).toBeVisible();

  await release();

  await expectBatchShown(page);
});

test("coming back after an upload finished still shows its refusals, once", async ({ page }) => {
  const release = await holdSecondFile(page);
  await upload(page, batch());
  await expect(page.getByRole("alert")).toContainText("bad.exe");
  const input = await page.getByLabel("Upload files").elementHandle();
  await leave(page);
  await expect(page.getByRole("heading", { level: 1, name: "Subjects" })).toBeVisible();

  await release();
  await page.waitForFunction((element) => !element.disabled, input);
  await expect(page.getByRole("heading", { level: 1, name: "Subjects" })).toBeVisible();
  await comeBack(page);
  await expectBatchShown(page);

  await leave(page);
  await comeBack(page);
  await expect(deleteButton(page, "second.txt")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a file whose record cannot be saved leaves no file behind", async ({ page }) => {
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === "documents") throw new DOMException("no", "UnknownError");
      return add.apply(this, args);
    };
  });
  await upload(page, fixture("sample.txt"));
  await expect(page.getByRole("alert")).toContainText("This file could not be saved.");
  await expect(page.getByRole("status")).toHaveText("Uploaded 0 of 1 file.");
  expect(await readStore(page, "files")).toEqual([]);
  expect(await readStore(page, "documents")).toEqual([]);
});
