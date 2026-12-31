import { expect, test } from "@playwright/test";
import { addSubjectWithText, readStore, signInAs } from "./helpers.js";

const cardLink = (page, name) => page.getByRole("main").getByRole("link", { name, exact: true });
const dialog = (page) => page.getByRole("dialog");

async function addSubject(page, name) {
  await page.getByRole("button", { name: "Add subject" }).click();
  await dialog(page).getByLabel("Subject name").fill(name);
  await dialog(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(cardLink(page, name)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await signInAs(page);
});

test("adds a subject that survives a reload and opens its material", async ({ page }) => {
  await expect(page.getByText("No subjects yet.")).toBeVisible();
  await addSubject(page, "Networks");
  await expect(cardLink(page, "Networks")).toBeFocused();
  await page.reload();
  await cardLink(page, "Networks").click();
  await expect(page).toHaveURL(/#\/subjects\/[^/]+\/material$/);
  await expect(page.getByRole("heading", { level: 1, name: "Networks" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Material" })).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "Back to subjects" }).click();
  await expect(cardLink(page, "Networks")).toBeVisible();
});

test("renames a subject, and cancelling keeps the name", async ({ page }) => {
  await addSubject(page, "Networks");
  await page.getByRole("button", { name: "Rename Networks" }).click();
  await dialog(page).getByLabel("Subject name").fill("Ignored");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(cardLink(page, "Networks")).toBeVisible();

  await page.getByRole("button", { name: "Rename Networks" }).click();
  await expect(dialog(page).getByLabel("Subject name")).toHaveValue("Networks");
  await dialog(page).getByLabel("Subject name").fill("Databases");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: "Rename Databases" })).toBeFocused();
  await page.reload();
  await expect(cardLink(page, "Databases")).toBeVisible();
  await expect(cardLink(page, "Networks")).toHaveCount(0);
});

test("deletes only after confirming", async ({ page }) => {
  await addSubject(page, "Databases");
  await addSubject(page, "Networks");
  await page.getByRole("button", { name: "Delete Databases" }).click();
  await expect(dialog(page)).toHaveAccessibleDescription(
    /"Databases" will be deleted with its files, quizzes, tasks and scores\./,
  );
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(cardLink(page, "Databases")).toBeVisible();

  await page.getByRole("button", { name: "Delete Databases" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(cardLink(page, "Databases")).toHaveCount(0);
  await expect(cardLink(page, "Networks")).toBeFocused();
  await page.reload();
  await expect(cardLink(page, "Networks")).toBeVisible();
  await expect(cardLink(page, "Databases")).toHaveCount(0);

  await page.getByRole("button", { name: "Delete Networks" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No subjects yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add subject" })).toBeFocused();
});

test("refuses an empty or too long name", async ({ page }) => {
  await page.getByRole("button", { name: "Add subject" }).click();
  const input = dialog(page).getByLabel("Subject name");
  const add = dialog(page).getByRole("button", { name: "Add", exact: true });
  await input.fill("   ");
  await add.click();
  await expect(dialog(page)).toContainText("Error: Enter a name.");
  await input.fill("a".repeat(81));
  await add.click();
  await expect(dialog(page)).toContainText("Error: Use at most 80 characters.");
  expect(await readStore(page, "subjects")).toEqual([]);
});

test("another user neither sees a subject nor can open it", async ({ page }) => {
  await addSubject(page, "Private");
  const [{ id }] = await readStore(page, "subjects");
  await signInAs(page, "other");
  await expect(page.getByText("No subjects yet.")).toBeVisible();
  await page.goto(`/#/subjects/${id}/material`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByText("Private")).toHaveCount(0);
});

test("shows markup in a name as plain text", async ({ page }) => {
  const name = "<img src=x onerror=alert(1)>";
  let alerted = false;
  page.on("dialog", (popup) => {
    alerted = true;
    popup.dismiss();
  });
  await addSubject(page, name);
  await cardLink(page, name).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByRole("main").locator("img")).toHaveCount(0);
  expect(alerted).toBe(false);
});

test("deleting a subject deletes its files and no others", async ({ page }) => {
  for (const [subject, file] of [["Networks", "sample.txt"], ["Databases", "sample.md"]]) {
    await addSubject(page, subject);
    await cardLink(page, subject).click();
    await page.getByLabel("Upload files").setInputFiles(`tests/fixtures/${file}`);
    await expect(page.getByRole("button", { name: `Delete ${file}` })).toBeVisible();
    await page.getByRole("link", { name: "Back to subjects" }).click();
  }
  await page.getByRole("button", { name: "Delete Networks" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(cardLink(page, "Networks")).toHaveCount(0);

  const documents = await readStore(page, "documents");
  expect(documents.map((record) => record.filename)).toEqual(["sample.md"]);
  const files = await readStore(page, "files");
  expect(files.map((file) => file.id)).toEqual([documents[0].id]);
});

test("rename refuses an empty or too long name", async ({ page }) => {
  await addSubject(page, "Networks");
  await page.getByRole("button", { name: "Rename Networks" }).click();
  const input = dialog(page).getByLabel("Subject name");
  const save = dialog(page).getByRole("button", { name: "Save" });
  await input.fill("   ");
  await save.click();
  await expect(dialog(page)).toContainText("Error: Enter a name.");
  await input.fill("a".repeat(81));
  await save.click();
  await expect(dialog(page)).toContainText("Error: Use at most 80 characters.");
  expect((await readStore(page, "subjects")).map((subject) => subject.name)).toEqual(["Networks"]);
});

/** Gives a subject a taken quiz and two tasks, one of them done. */
function addWork(page, subjectId, scores) {
  return page.evaluate(
    async ({ subjectId, scores }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
      const quiz = await db.addQuiz(userId, subjectId, { difficulty: "easy" });
      const answers = [];
      for (const score of scores) {
        const question = await db.addQuestion(userId, quiz.id, {
          type: "true-false",
          topic: "DNS",
          prompt: "?",
          options: ["True", "False"],
          answer: "True",
          explanation: ".",
        });
        answers.push({ questionId: question.id, userAnswer: "True", score });
      }
      await db.addAttempts(userId, quiz.id, answers);
      for (const status of ["done", "open"]) {
        const task = await db.addTask(userId, subjectId, { topic: "DNS", instructions: "x", checklist: ["1", "2"] });
        await db.updateTask(userId, task.id, { status });
      }
    },
    { subjectId, scores },
  );
}

const card = (page, name) => page.getByRole("article").filter({ has: page.getByRole("link", { name, exact: true }) });

test("each card shows its files, average score and tasks done", async ({ page }) => {
  const files = [{ filename: "a.txt", text: "One." }, { filename: "b.txt", text: "Two." }];
  const { subjectId } = await addSubjectWithText(page, "Networks", files);
  await addSubjectWithText(page, "Databases", []);
  await addWork(page, subjectId, [1, 0.5]);
  await page.reload();
  await expect(card(page, "Networks")).toContainText("2 files · Average score 75% · 1 of 2 tasks done");
  await expect(card(page, "Databases")).toContainText("0 files · No quiz score yet · No tasks yet");
});

test("deleting a subject leaves none of its quizzes, tasks or scores", async ({ page }) => {
  const { subjectId } = await addSubjectWithText(page, "Networks", [{ filename: "a.txt", text: "One." }]);
  await addWork(page, subjectId, [1]);
  await page.reload();
  await page.getByRole("button", { name: "Delete Networks" }).click();
  await dialog(page).getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No subjects yet.")).toBeVisible();
  for (const store of ["documents", "files", "chunks", "quizzes", "questions", "attempts", "tasks"]) {
    expect(await readStore(page, store), store).toEqual([]);
  }
});

test("the figures of a subject are only its owner's", async ({ page }) => {
  const { subjectId } = await addSubjectWithText(page, "Private", [{ filename: "a.txt", text: "One." }]);
  await addWork(page, subjectId, [1]);
  await signInAs(page, "other");
  await expect(page.getByText("No subjects yet.")).toBeVisible();
  const seen = await page.evaluate(async () => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
    return (await db.listSubjectStats(userId)).size;
  });
  expect(seen).toBe(0);
});

test("lists many subjects with their progress quickly", async ({ page }) => {
  await page.evaluate(async () => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
    for (let i = 0; i < 100; i += 1) {
      const subject = await db.addSubject(userId, `Subject ${i}`);
      for (let j = 0; j < 5; j += 1) {
        await db.addTask(userId, subject.id, { topic: "t", instructions: "x", checklist: ["1", "2"] });
      }
    }
  });
  // Counted rather than timed: the work must not grow with the number of subjects.
  await page.addInitScript(() => {
    const open = IDBDatabase.prototype.transaction;
    window.transactions = 0;
    IDBDatabase.prototype.transaction = function (...args) {
      window.transactions += 1;
      return open.apply(this, args);
    };
  });
  await page.reload();
  await expect(page.getByRole("article")).toHaveCount(100);
  await expect(card(page, "Subject 99")).toContainText("0 of 5 tasks done");
  expect(await page.evaluate(() => window.transactions)).toBeLessThan(10);
});
