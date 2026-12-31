import { expect, test } from "@playwright/test";
import { addSubjectWithText, signInAs } from "./helpers.js";

const table = (page, name) => page.getByRole("table", { name });
const row = (page, topic) => table(page, "Topics").getByRole("row").filter({ hasText: topic });

/**
 * Saves a quiz with one question per topic and, if scores are given, one run
 * through it. Resolves with { quizId, questionIds }.
 */
function addQuiz(page, subjectId, topics, scores) {
  return page.evaluate(
    async ({ subjectId, topics, scores }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
      const quiz = await db.addQuiz(userId, subjectId, { difficulty: "easy" });
      const questionIds = [];
      for (const topic of topics) {
        const question = { type: "true-false", topic, prompt: "?", options: ["True", "False"], answer: "True" };
        questionIds.push((await db.addQuestion(userId, quiz.id, { ...question, explanation: "." })).id);
      }
      if (scores) {
        await db.addAttempts(
          userId,
          quiz.id,
          scores.map((score, index) => ({ questionId: questionIds[index], userAnswer: "True", score })),
        );
      }
      return { quizId: quiz.id, questionIds };
    },
    { subjectId, topics, scores },
  );
}

/** Takes a saved quiz again. */
function retake(page, { quizId, questionIds }, scores) {
  return page.evaluate(
    async ({ quizId, questionIds, scores }) => {
      const db = await import("/js/db.js");
      const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
      await db.addAttempts(
        userId,
        quizId,
        scores.map((score, index) => ({ questionId: questionIds[index], userAnswer: "True", score })),
      );
    },
    { quizId, questionIds, scores },
  );
}

async function newSubject(page) {
  return (await addSubjectWithText(page, "Networks", [])).subjectId;
}

async function openProgress(page, subjectId) {
  await page.goto(`/#/subjects/${subjectId}/progress`);
  await page.reload();
  await expect(page.getByRole("heading", { level: 2, name: "Progress" })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await signInAs(page);
});

test("says when there is nothing to show yet", async ({ page }) => {
  const subjectId = await newSubject(page);
  await addQuiz(page, subjectId, ["DNS"]); // made but never taken
  await openProgress(page, subjectId);
  await expect(page.getByText("Nothing to show yet.")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await page.getByRole("link", { name: "Take a quiz" }).click();
  await expect(page).toHaveURL(new RegExp(`${subjectId}/quiz$`));
});

test("shows the overall score, topics weakest first, and the history", async ({ page }) => {
  const subjectId = await newSubject(page);
  const { quizId } = await addQuiz(page, subjectId, ["DNS", "TCP", "TCP"], [1, 0, 0.5]);
  await openProgress(page, subjectId);

  await expect(page.getByRole("progressbar", { name: "Overall score" })).toHaveJSProperty("value", 0.5);
  await expect(page.getByRole("paragraph").filter({ hasText: /^50%$/ })).toBeVisible();
  const rows = table(page, "Topics").getByRole("row");
  await expect(rows.nth(1)).toContainText("TCP");
  await expect(rows.nth(2)).toContainText("DNS");
  await expect(row(page, "TCP").getByRole("cell")).toHaveText(["TCP", "25%", "2", "Weak"]);
  await expect(row(page, "DNS").getByRole("cell")).toHaveText(["DNS", "100%", "1", "Good"]);

  const history = table(page, "Score history").getByRole("row");
  await expect(history).toHaveCount(2);
  await expect(history.nth(1)).toContainText("50%");
  await expect(history.nth(1).getByRole("cell").first()).toContainText(String(new Date().getFullYear()));
  await history.nth(1).getByRole("link", { name: /^Open quiz taken/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/quizzes/${quizId}$`));
});

test("says that quizzes lean towards weak topics and links to the Quiz tab", async ({ page }) => {
  const subjectId = await newSubject(page);
  await addQuiz(page, subjectId, ["DNS"], [0]);
  await openProgress(page, subjectId);
  await expect(page.getByText("New quizzes lean towards your weak topics.")).toBeVisible();
  await page.getByRole("link", { name: "Go to the Quiz tab" }).click();
  await expect(page).toHaveURL(new RegExp(`${subjectId}/quiz$`));
});

test("a better attempt changes which topics are weak", async ({ page }) => {
  const subjectId = await newSubject(page);
  const quiz = await addQuiz(page, subjectId, ["DNS"], [0]);
  await openProgress(page, subjectId);
  await expect(row(page, "DNS")).toContainText("Weak");

  await retake(page, quiz, [1]);
  await openProgress(page, subjectId);
  await expect(row(page, "DNS").getByRole("cell")).toHaveText(["DNS", "100%", "1", "Good"]);
  const history = table(page, "Score history").getByRole("row");
  await expect(history).toHaveCount(3);
  await expect(history.nth(1)).toContainText("100%");
  await expect(history.nth(2)).toContainText("0%");
});

test("mentions ungraded answers and does not count them", async ({ page }) => {
  const subjectId = await newSubject(page);
  await addQuiz(page, subjectId, ["DNS", "TCP"], [1, null]);
  await addQuiz(page, subjectId, ["UDP"], [null]);
  await openProgress(page, subjectId);
  await expect(page.getByText("2 answers are not graded and are not counted in the scores.")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Overall score" })).toHaveJSProperty("value", 1);
  await expect(row(page, "TCP")).toHaveCount(0);
  await expect(table(page, "Score history")).toContainText("100% (1 of 2 graded)");
  await expect(table(page, "Score history")).toContainText("Not graded");
});

test("counts tasks done out of all of them", async ({ page }) => {
  const subjectId = await newSubject(page);
  await page.evaluate(async (subjectId) => {
    const db = await import("/js/db.js");
    const userId = localStorage.getItem((await import("/js/auth.js")).USER_KEY);
    for (const topic of ["A", "B", "C"]) {
      const task = await db.addTask(userId, subjectId, { topic, instructions: "x", checklist: ["1", "2"] });
      if (topic === "A") await db.updateTask(userId, task.id, { status: "done" });
    }
  }, subjectId);
  await openProgress(page, subjectId);
  await expect(page.getByText("1 of 3", { exact: true })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Tasks done" })).toHaveJSProperty("value", 1);
  await expect(page.getByRole("progressbar", { name: "Tasks done" })).toHaveJSProperty("max", 3);
  await expect(page.getByText("No graded answers yet.")).toBeVisible();
});

test("shows markup in a topic as text", async ({ page }) => {
  const markup = "<img src=x onerror=alert(1)>";
  const subjectId = await newSubject(page);
  await addQuiz(page, subjectId, [markup], [0]);
  await openProgress(page, subjectId);
  await expect(row(page, markup)).toBeVisible();
  await expect(page.getByRole("main").locator("img")).toHaveCount(0);
});

test("another user sees none of it", async ({ page }) => {
  const subjectId = await newSubject(page);
  await addQuiz(page, subjectId, ["Secret topic"], [1]);
  await signInAs(page, "other");
  await page.goto(`/#/subjects/${subjectId}/progress`);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(page.getByText("Secret topic")).toHaveCount(0);
});
