import { expect, test } from "@playwright/test";
import { FAKE_OLLAMA_URL, FAKE_SETTINGS, signInAs, useSettings, addSubjectWithText, readStore } from "./helpers.js";

const settingsButton = (page) => page.getByRole("button", { name: "Settings" });
const dialog = (page) => page.getByRole("dialog", { name: "Settings" });
const address = (page) => dialog(page).getByLabel("Ollama address");
const chatModel = (page) => dialog(page).getByLabel("Chat model");
const embedModel = (page) => dialog(page).getByLabel("Embedding model");
const checkButton = (page) => dialog(page).getByRole("button", { name: "Check connection" });
const header = (page) => page.getByRole("banner");
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("study-partner:settings")));
const heading = (page, name) => page.getByRole("heading", { level: 1, name });
const go = (page, hash) => page.evaluate((value) => (location.hash = value), hash);

/** Counts the health checks. */
function checks(page) {
  const seen = [];
  page.on("request", (request) => request.url().endsWith("/api/tags") && seen.push(request.url()));
  return seen;
}

async function addSubject(page, name = "Networks") {
  await page.getByRole("button", { name: "Add subject" }).click();
  await page.getByRole("dialog").getByLabel("Subject name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("link", { name, exact: true }).click();
  await expect(heading(page, name)).toBeVisible();
}

test("logged out, there is no Settings button and nothing is asked of Ollama", async ({ page }) => {
  const seen = checks(page);
  await page.goto("/#/register");
  await expect(heading(page, "Create an account")).toBeVisible();
  await expect(settingsButton(page)).toHaveCount(0);
  await expect(header(page).getByText(/AI|Ollama/)).toHaveCount(0);
  expect(seen).toEqual([]);
});

for (const [title, partial, words] of [
  ["all good", {}, "AI ready"],
  ["a missing chat model", { chatModel: "absent" }, "Chat model missing"],
  ["a missing embedding model", { embedModel: "absent" }, "Embedding model missing"],
  ["both models missing", { chatModel: "absent", embedModel: "gone" }, "AI models missing"],
  ["Ollama not running", { baseUrl: "http://localhost:1" }, "Ollama not reachable"],
]) {
  test(`the header says ${title}`, async ({ page }) => {
    await useSettings(page, partial);
    await signInAs(page);
    await expect(header(page).getByText(words, { exact: true })).toBeVisible();
    await expect(heading(page, "Subjects")).toBeVisible();
  });
}

test("a slow check does not delay the page or take focus", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  await page.route("**/api/tags", async (route) => {
    await gate;
    await route.continue();
  });
  await signInAs(page);
  await page.getByRole("button", { name: "Add subject" }).focus();
  await expect(header(page).getByText("AI ready")).toHaveCount(0);
  release();
  await expect(header(page).getByText("AI ready")).toBeVisible();
  await expect(page.getByRole("button", { name: "Add subject" })).toBeFocused();
});

test("navigation checks again only after 30 seconds", async ({ page }) => {
  const start = new Date("2026-01-01T10:00:00Z").getTime();
  await page.clock.setFixedTime(start);
  const seen = checks(page);
  await signInAs(page);
  await expect(header(page).getByText("AI ready")).toBeVisible();
  await addSubject(page);
  await page.clock.setFixedTime(start + 29_000);
  await page.getByRole("link", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Ask" })).toBeVisible();
  expect(seen).toHaveLength(1);

  await page.clock.setFixedTime(start + 31_000);
  await page.getByRole("link", { name: "Back to subjects" }).click();
  await expect(heading(page, "Subjects")).toBeVisible();
  await expect.poll(() => seen.length).toBe(2);
});

test("saving keeps the settings and checks again at once", async ({ page }) => {
  await signInAs(page);
  await expect(header(page).getByText("AI ready")).toBeVisible();
  await settingsButton(page).click();
  await expect(address(page)).toHaveValue(FAKE_OLLAMA_URL);
  await expect(chatModel(page)).toHaveValue("fake-chat");
  await expect(embedModel(page)).toHaveValue("fake-embed");
  await expect(dialog(page)).toContainText("files must be indexed again");

  await chatModel(page).fill("  absent  ");
  await address(page).fill(`${FAKE_OLLAMA_URL}/`);
  await dialog(page).getByRole("button", { name: "Save" }).click();

  await expect(dialog(page)).toHaveCount(0);
  await expect(header(page).getByText("Chat model missing")).toBeVisible();
  await expect(settingsButton(page)).toBeFocused();
  expect(await stored(page)).toEqual({ ...FAKE_SETTINGS, chatModel: "absent" });
  await page.reload();
  await settingsButton(page).click();
  await expect(chatModel(page)).toHaveValue("absent");
});

test("Cancel saves nothing", async ({ page }) => {
  await signInAs(page);
  await settingsButton(page).click();
  await chatModel(page).fill("other");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await stored(page)).toEqual(FAKE_SETTINGS);
});

test("a wrong address or an empty model name is refused", async ({ page }) => {
  await signInAs(page);
  await settingsButton(page).click();
  for (const bad of ["", "http://example.com:11434", "file:///tmp", `${FAKE_OLLAMA_URL}/api`]) {
    await address(page).fill(bad);
    await dialog(page).getByRole("button", { name: "Save" }).click();
    await expect(address(page)).toHaveAttribute("aria-invalid", "true");
    await expect(address(page)).toBeFocused();
    await expect(address(page)).toHaveAccessibleDescription(/Error: /);
  }
  await address(page).fill(FAKE_OLLAMA_URL);
  await chatModel(page).fill(" ");
  await embedModel(page).fill("");
  await checkButton(page).click();
  await expect(address(page)).not.toHaveAttribute("aria-invalid");
  await expect(chatModel(page)).toHaveAccessibleDescription("Error: Enter a model name.");
  await expect(embedModel(page)).toHaveAccessibleDescription(/Error: Enter a model name\./);
  await expect(dialog(page)).toBeVisible();
  expect(await stored(page)).toEqual(FAKE_SETTINGS);
});

test("Check connection reports on the typed values without saving them", async ({ page }) => {
  await signInAs(page);
  await settingsButton(page).click();
  const result = dialog(page).getByRole("status");

  await checkButton(page).click();
  await expect(result).toContainText("Ollama is reachable.");
  await expect(result).toContainText("Chat model fake-chat is available.");
  await expect(result).toContainText("Embedding model fake-embed is available.");

  await chatModel(page).fill("llama9:1b");
  await expect(result).toBeEmpty();
  await checkButton(page).click();
  await expect(result).toContainText("Chat model llama9:1b is not available.");
  await expect(result).toContainText("ollama pull llama9:1b");
  await expect(result).toContainText("or enter another installed model above");
  await expect(result).toContainText("Embedding model fake-embed is available.");

  await embedModel(page).fill("nothing");
  await checkButton(page).click();
  await expect(result).toContainText("ollama pull nothing");

  await address(page).fill("http://localhost:1");
  await checkButton(page).click();
  await expect(result).toContainText("Ollama is not reachable at http://localhost:1.");
  expect(await stored(page)).toEqual(FAKE_SETTINGS);
});

/** An Ollama with these models besides the fake embedding model. */
const installed = (page, ...models) =>
  page.route("**/api/tags", (route) =>
    route.fulfill({ json: { models: [...models, "fake-embed:latest"].map((name) => ({ name })) } }),
  );

async function checkTyped(page, model) {
  await signInAs(page);
  await settingsButton(page).click();
  await chatModel(page).fill(model);
  await checkButton(page).click();
  return dialog(page).getByRole("status");
}

test("with only the normal model, the AI is ready and Check connection says which is used", async ({ page }) => {
  await installed(page, "qwen3.5:0.8b");
  await useSettings(page, { chatModel: "qwen3.5-256k:0.8b" });
  const result = await checkTyped(page, "qwen3.5-256k:0.8b");
  await expect(result).toContainText("qwen3.5-256k:0.8b is not installed, so qwen3.5:0.8b is used instead.");
  await expect(result.locator("code")).toHaveCount(0);
  await expect(header(page).getByText("AI ready")).toBeVisible();
});

test("with the default model installed, nothing is said about another", async ({ page }) => {
  await installed(page, "qwen3.5-256k:0.8b", "qwen3.5:0.8b");
  const result = await checkTyped(page, "qwen3.5-256k:0.8b");
  await expect(result).toContainText("Chat model qwen3.5-256k:0.8b is available.");
  await expect(result).not.toContainText("instead");
});

for (const [model, command] of [
  ["qwen3.5-256k:0.8b", "ollama pull qwen3.5:0.8b"],
  ["qwen3.5-256k:2b", "ollama pull qwen3.5-256k:2b"],
]) {
  test(`Check connection gives the command that works for a missing ${model}`, async ({ page }) => {
    await installed(page);
    const result = await checkTyped(page, model);
    await expect(result).toContainText(
      `Chat model ${model} is not available. To install it, run ${command}, or enter another installed model above.`,
    );
    await expect(result.locator("code")).toHaveText([command]);
  });
}

test("a subject has five tabs and shows only the current one", async ({ page }) => {
  await signInAs(page);
  await addSubject(page);
  const tabs = page.getByRole("navigation", { name: "Subject" });
  await expect(tabs.getByRole("link")).toHaveText(["Material", "Ask", "Quiz", "Tasks", "Progress"]);
  for (const name of ["Ask", "Quiz", "Tasks", "Progress", "Material"]) {
    await tabs.getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${name.toLowerCase()}$`));
    await expect(tabs.locator("[aria-current]")).toHaveText([name]);
    await expect(tabs.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText([name]);
  }
});

test("views get a signal that aborts when the page is left or redrawn", async ({ page }) => {
  // A view that records what the router gives it.
  await page.route("**/js/views/ask.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export async function renderAsk({ signal, refresh, subjectId }) {
        (window.signals ??= []).push(signal);
        window.redraw = refresh;
        const heading = document.createElement("h2");
        heading.textContent = "Recorded " + subjectId;
        return heading;
      }`,
    }),
  );
  await signInAs(page);
  await addSubject(page);
  const aborted = () => page.evaluate(() => window.signals.map((signal) => signal.aborted));
  await page.getByRole("link", { name: "Ask", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Recorded / })).toBeVisible();
  expect(await aborted()).toEqual([false]);

  await page.evaluate(() => window.redraw());
  expect(await aborted()).toEqual([true, false]);

  await page.getByRole("link", { name: "Tasks", exact: true }).click();
  await expect(page.getByRole("heading", { level: 2, name: "Tasks" })).toBeVisible();
  expect(await aborted()).toEqual([true, true]);
});

test("an upload finishing after a tab change does not redraw the other tab", async ({ page }) => {
  await signInAs(page);
  await addSubject(page);
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    const gate = new Promise((resolve) => (window.releaseFile = resolve));
    Blob.prototype.arrayBuffer = async function (...args) {
      await gate;
      return read.apply(this, args);
    };
  });
  const input = await page.getByLabel("Upload files").elementHandle();
  await page.getByLabel("Upload files").setInputFiles("tests/fixtures/sample.txt");
  await page.getByRole("link", { name: "Ask", exact: true }).click();
  const shown = await page.getByRole("heading", { level: 2, name: "Ask" }).elementHandle();
  await page.evaluate(() => window.releaseFile());
  await page.waitForFunction((element) => !element.disabled, input);
  expect(await shown.evaluate((element) => element.isConnected)).toBe(true);
});

test("the quiz address of a quiz that does not exist says so", async ({ page }) => {
  await signInAs(page);
  await go(page, "#/quizzes/nothing");
  await expect(heading(page, "Page not found")).toBeVisible();
});

test("addSubjectWithText makes an indexed subject", async ({ page }) => {
  await signInAs(page);
  const made = await addSubjectWithText(page, "Networks", [{ filename: "notes.txt", text: "Routers forward packets." }]);
  expect(made.documents.map((d) => d.filename)).toEqual(["notes.txt"]);
  expect(await readStore(page, "documents")).toMatchObject([{ status: "ready", embedModel: "fake-embed" }]);
  expect(await readStore(page, "chunks")).toHaveLength(1);
});

test("using the app never contacts the real Ollama", async ({ page, context }) => {
  const urls = [];
  context.on("request", (request) => urls.push(request.url()));
  await signInAs(page);
  await addSubject(page);
  for (const name of ["Ask", "Quiz", "Tasks", "Progress"]) {
    await page.getByRole("link", { name, exact: true }).click();
    await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  }
  await settingsButton(page).click();
  await checkButton(page).click();
  await expect(dialog(page).getByRole("status")).toContainText("Ollama is reachable.");
  expect(urls.filter((url) => url.startsWith(FAKE_OLLAMA_URL)).length).toBeGreaterThan(0);
  expect(urls.filter((url) => url.includes(":11434"))).toEqual([]);
});

/** Holds the first health check back until the returned function is called. */
async function holdFirstCheck(page) {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let count = 0;
  await page.route("**/api/tags", async (route) => {
    if (++count === 1) await gate;
    await route.continue();
  });
  return release;
}

/** Makes window.answers count the health replies the app has read. */
function countAnswers(page) {
  return page.addInitScript(() => {
    window.answers = 0;
    const json = Response.prototype.json;
    Response.prototype.json = async function (...args) {
      const value = await json.apply(this, args);
      if (this.url.endsWith("/api/tags")) window.answers += 1;
      return value;
    };
  });
}

/** Waits until `count` health replies were read and the app has acted on them. */
async function answered(page, count) {
  await page.waitForFunction((n) => window.answers === n, count);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
}

/** Saves settings in a second tab, which the first hears of as a storage event. */
async function saveInAnotherTab(context, settings) {
  const other = await context.newPage();
  await other.goto("/#/login");
  await useSettings(other, settings);
}

// What the router does when another tab logs in as the same user: draws the page again.
const redraw = (page) => page.evaluate(() => window.dispatchEvent(new StorageEvent("storage", { key: null })));

/** Redraws and waits for the new content of main. */
async function redrawn(page) {
  const old = await page.getByRole("main").getByRole("heading", { level: 1 }).elementHandle();
  await redraw(page);
  await page.waitForFunction((element) => !element.isConnected, old);
}

test("settings saved in another tab are checked again", async ({ page, context }) => {
  await signInAs(page);
  await expect(header(page).getByText("AI ready")).toBeVisible();
  await saveInAnotherTab(context, { chatModel: "absent" });
  await expect(header(page).getByText("Chat model missing")).toBeVisible();
});

test("settings saved in another tab during the first check are not ignored", async ({ page, context }) => {
  const release = await holdFirstCheck(page);
  await signInAs(page);
  await saveInAnotherTab(context, { chatModel: "absent" });
  await expect(header(page).getByText("Chat model missing")).toBeVisible();
  release();
});

test("an older health result does not overwrite a newer one", async ({ page }) => {
  await countAnswers(page);
  const release = await holdFirstCheck(page);
  await signInAs(page);
  await settingsButton(page).click();
  await chatModel(page).fill("absent");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(header(page).getByText("Chat model missing")).toBeVisible();
  release(); // the older check, made with the models that were there
  await answered(page, 2);
  await expect(header(page).getByText("Chat model missing")).toBeVisible();
});

test("an unchanged status is not written, so not announced, again", async ({ page, context }) => {
  await countAnswers(page);
  await signInAs(page);
  await expect(header(page).getByText("AI ready")).toBeVisible();
  await page.evaluate(() => {
    window.writes = 0;
    const status = document.getElementById("health");
    new MutationObserver((records) => (window.writes += records.length)).observe(status, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  // A trailing slash changes what is stored (or no event fires) but not the result.
  await saveInAnotherTab(context, { baseUrl: `${FAKE_OLLAMA_URL}/` });
  await answered(page, 2);
  expect(await page.evaluate(() => window.writes)).toBe(0);
});

test("a slow page that was left does not replace the new one", async ({ page }) => {
  await page.route("**/js/views/ask.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `export async function renderAsk() {
        window.started = true;
        await new Promise((resolve) => (window.release = resolve));
        const heading = document.createElement("h2");
        heading.textContent = "Too late";
        return heading;
      }`,
    }),
  );
  await signInAs(page);
  await addSubject(page);
  await page.getByRole("link", { name: "Ask", exact: true }).click();
  await page.waitForFunction(() => window.started);
  await page.getByRole("link", { name: "Tasks", exact: true }).click();
  const tasks = page.getByRole("heading", { level: 2, name: "Tasks" });
  await expect(tasks).toBeVisible();
  await page.evaluate(() => {
    window.release();
    return new Promise((resolve) => setTimeout(resolve));
  });
  await expect(tasks).toBeVisible();
  await expect(page.getByRole("heading", { name: "Too late" })).toHaveCount(0);
});

test("a redraw leaves focus in the header, and moves lost focus to main", async ({ page }) => {
  await signInAs(page);
  await addSubject(page);
  for (const control of [settingsButton(page), page.getByRole("button", { name: "Log out" }), page.getByLabel("Theme")]) {
    await control.focus();
    await redrawn(page);
    await expect(control).toBeFocused();
  }
  await page.getByRole("link", { name: "Back to subjects" }).focus();
  await redrawn(page);
  await expect(page.getByRole("main")).toBeFocused();
  // A new address takes focus to the page, even from the header.
  await settingsButton(page).focus();
  await go(page, "#/");
  await expect(page.getByRole("main")).toBeFocused();
});

test("a redraw keeps the Settings dialog; a new address or a logout closes it", async ({ page, context }) => {
  await signInAs(page);
  await addSubject(page);
  await settingsButton(page).click();
  await chatModel(page).fill("half-typed");
  await redrawn(page);
  await expect(chatModel(page)).toHaveValue("half-typed");
  await expect(chatModel(page)).toBeFocused();

  await go(page, "#/");
  await expect(dialog(page)).toHaveCount(0);

  await settingsButton(page).click();
  const other = await context.newPage();
  await other.goto("/#/");
  await other.getByRole("button", { name: "Log out" }).click();
  await expect(heading(page, "Log in")).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("a redraw cancels the question a page was asking, and it can be asked again", async ({ page }) => {
  await signInAs(page);
  await addSubject(page);
  await page.getByLabel("Upload files").setInputFiles("tests/fixtures/sample.txt");
  const remove = page.getByRole("button", { name: "Delete sample.txt" });
  await remove.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await redrawn(page);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await readStore(page, "documents")).toHaveLength(1);
  await remove.click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No files yet.")).toBeVisible();
});
