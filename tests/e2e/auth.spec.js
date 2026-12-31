import { expect, test } from "@playwright/test";
import { readStore } from "./helpers.js";

const USER_KEY = "study-partner:user-id";
const PASSWORD = "correct horse battery";

const heading = (page, name) => page.getByRole("heading", { level: 1, name });
const passwordBox = (page) => page.getByLabel("Password", { exact: true });
const logOutButton = (page) => page.getByRole("button", { name: "Log out" });

async function fillRegister(page, username, password = PASSWORD, confirmation = password) {
  await page.getByLabel("Username").fill(username);
  await passwordBox(page).fill(password);
  await page.getByLabel("Confirm password").fill(confirmation);
  await page.getByRole("button", { name: "Create account" }).click();
}

async function fillLogin(page, username, password = PASSWORD) {
  await page.getByLabel("Username").fill(username);
  await passwordBox(page).fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

async function register(page, username = "student") {
  await page.goto("/#/register");
  await fillRegister(page, username);
  await expect(logOutButton(page)).toBeVisible();
}

async function logOut(page) {
  await logOutButton(page).click();
  await expect(heading(page, "Log in")).toBeVisible();
}

async function expectLoggedOut(page) {
  await expect(page).toHaveURL(/#\/login$/);
  await expect(heading(page, "Log in")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Main" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Subjects" })).toHaveCount(0);
  await expect(logOutButton(page)).toHaveCount(0);
}

test("logged out, every other address goes to the login page", async ({ page }) => {
  for (const address of ["/", "/#/", "/#/subjects/abc/material", "/#/quizzes/abc", "/#/nonsense"]) {
    await page.goto("about:blank");
    await page.goto(address);
    await expectLoggedOut(page);
  }
  // Changing only the hash, without a page load.
  await page.evaluate(() => (location.hash = "#/subjects/abc/material"));
  await expectLoggedOut(page);
});

test("registering logs the new user in", async ({ page }) => {
  await page.goto("/#/login");
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(heading(page, "Create an account")).toBeVisible();
  await expect(page.getByText("A forgotten password cannot be reset.")).toBeVisible();
  await expect(page.getByText("only hides pages and is not security")).toBeVisible();

  await fillRegister(page, "  Omar ");

  await expect(page).toHaveURL(/#\/$/);
  await expect(page.getByRole("navigation", { name: "Main" })).toContainText("omar");
  await expect(logOutButton(page)).toBeVisible();
});

test("logging in returns to the page first asked for", async ({ page }) => {
  await register(page);
  const subjectId = await page.evaluate(async (key) => {
    const { addSubject } = await import("/js/db.js");
    return (await addSubject(localStorage.getItem(key), "Networks")).id;
  }, USER_KEY);
  await logOut(page);

  // A new visit: leaving first makes the next address a page load.
  await page.goto("about:blank");
  await page.goto(`/#/subjects/${subjectId}/material`);
  await expectLoggedOut(page);
  await fillLogin(page, "STUDENT");

  await expect(page).toHaveURL(new RegExp(`#/subjects/${subjectId}/material$`));
  await expect(logOutButton(page)).toBeVisible();
});

test("a wrong password and an unknown user are refused with the same message", async ({ page }) => {
  await register(page);
  await logOut(page);

  for (const [username, password] of [
    ["student", "wrong password"],
    ["nobody", PASSWORD],
  ]) {
    await page.reload();
    await fillLogin(page, username, password);
    await expect(page.getByRole("alert")).toHaveText("Error: Wrong username or password.");
    await expect(page.getByLabel("Username")).toBeFocused();
    await expect(page.getByRole("button", { name: "Log in" })).toBeEnabled();
    await expectLoggedOut(page);
  }
});

test("login survives a reload", async ({ page }) => {
  await register(page);
  await page.reload();
  await expect(logOutButton(page)).toBeVisible();
  await expect(page).toHaveURL(/#\/$/);
});

test("logging out hides pages again, and Back does not reveal them", async ({ page }) => {
  await register(page);
  await page.evaluate(() => (location.hash = "#/quizzes/abc"));
  await expect(heading(page, "Page not found")).toBeVisible();
  await logOut(page);
  await expectLoggedOut(page);

  await page.goBack();
  await expectLoggedOut(page);
});

test("a taken username is refused, ignoring case", async ({ page }) => {
  await register(page, "omar");
  await logOut(page);
  await page.goto("/#/register");

  await fillRegister(page, " OMAR ", "another password");

  await expect(page.getByText("Error: That username is taken.")).toBeVisible();
  await expect(page.getByLabel("Username")).toBeFocused();
  await expect(page.getByLabel("Username")).toHaveAttribute("aria-invalid", "true");
  await expect(logOutButton(page)).toHaveCount(0);
  expect(await readStore(page, "users")).toHaveLength(1);
});

test("registration shows validation errors and focuses the first", async ({ page }) => {
  await page.goto("/#/register");
  const username = page.getByLabel("Username");
  const confirmation = page.getByLabel("Confirm password");

  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("Error: Enter a username.")).toBeVisible();
  await expect(page.getByText("Error: Enter a password.")).toBeVisible();
  await expect(username).toBeFocused();

  await fillRegister(page, "omar", "short");
  await expect(page.getByText("Error: Use at least 8 characters.")).toBeVisible();
  await expect(page.getByText("Error: Enter a username.")).toBeHidden();
  await expect(passwordBox(page)).toBeFocused();

  await fillRegister(page, "omar", PASSWORD, "something else");
  await expect(page.getByText("Error: The passwords do not match.")).toBeVisible();
  await expect(confirmation).toBeFocused();

  await fillRegister(page, "a b");
  await expect(page.getByText("Error: Use 3 to 30 letters")).toBeVisible();
  await expect(username).toBeFocused();

  // readStore rejects until the app has made the database, which these attempts never do.
  await page.evaluate(async () => (await import("/js/db.js")).getUserByUsername("omar"));
  expect(await readStore(page, "users")).toHaveLength(0);
});

test("login asks for both fields", async ({ page }) => {
  await page.goto("/#/login");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("Error: Enter a username.")).toBeVisible();
  await expect(page.getByText("Error: Enter a password.")).toBeVisible();
  await expect(page.getByLabel("Username")).toBeFocused();
});

test("Enter submits, and the button is disabled while working", async ({ page }) => {
  await page.goto("/#/register");
  // Hold the hashing back until the test lets it go.
  await page.evaluate(() => {
    const derive = crypto.subtle.deriveBits.bind(crypto.subtle);
    const gate = new Promise((resolve) => (window.releaseHash = resolve));
    crypto.subtle.deriveBits = async (...args) => {
      await gate;
      return derive(...args);
    };
  });
  await page.getByLabel("Username").fill("omar");
  await passwordBox(page).fill(PASSWORD);
  await page.getByLabel("Confirm password").fill(PASSWORD);
  await page.getByLabel("Confirm password").press("Enter");

  await expect(page.getByRole("button", { name: "Create account" })).toBeDisabled();
  await page.evaluate(() => window.releaseHash());
  await expect(logOutButton(page)).toBeVisible();
});

test("only the user id is kept, and no plain password", async ({ page }) => {
  await register(page);
  await logOut(page);
  await fillLogin(page, "student");
  await expect(logOutButton(page)).toBeVisible();

  const users = await readStore(page, "users");
  expect(users).toHaveLength(1);
  expect(Object.keys(users[0]).sort()).toEqual(["createdAt", "id", "passwordHash", "salt", "username"]);
  expect(JSON.stringify(users)).not.toContain(PASSWORD);
  expect(Buffer.from(users[0].salt, "base64")).toHaveLength(16);

  const stored = await page.evaluate(() => ({
    // The AI settings are there before every test (playwright.config.js).
    local: Object.entries(localStorage).filter(([key]) => key !== "study-partner:settings"),
    session: Object.entries(sessionStorage),
  }));
  expect(stored.local).toEqual([[USER_KEY, users[0].id]]);
  expect(JSON.stringify(stored.session)).not.toContain(PASSWORD);
});

test("logging out in one tab logs out the other", async ({ page, context }) => {
  await register(page);
  const other = await context.newPage();
  await other.goto("/#/");
  await expect(logOutButton(other)).toBeVisible();

  await logOut(page);

  await expectLoggedOut(other);
});

/** Registers "other" and "student", and leaves "student" on the page of their subject. */
async function twoUsersOnASubject(page) {
  await register(page, "other");
  await logOut(page);
  await page.getByRole("link", { name: "Create an account" }).click();
  await fillRegister(page, "student");
  await expect(logOutButton(page)).toBeVisible();
  await page.getByRole("button", { name: "Add subject" }).click();
  await page.getByRole("dialog").getByLabel("Subject name").fill("Networks");
  await page.getByRole("dialog").getByRole("button", { name: "Add", exact: true }).click();
  await page.getByRole("link", { name: "Networks" }).click();
  await expect(heading(page, "Networks")).toBeVisible();
}

async function expectOwnSubjects(page, username) {
  await expect(page.getByRole("navigation", { name: "Main" })).toContainText(username);
  await expect(page).toHaveURL(/#\/$/);
  await expect(heading(page, "Subjects")).toBeVisible();
}

test("after logging out in another tab, the next user starts at their own subjects", async ({ page, context }) => {
  await twoUsersOnASubject(page);
  const other = await context.newPage();
  await other.goto("/#/");
  await logOut(other);
  await expectLoggedOut(page);

  await fillLogin(page, "other");

  await expectOwnSubjects(page, "other");
});

test("after logging out and pressing Back, the next user starts at their own subjects", async ({ page }) => {
  await twoUsersOnASubject(page);
  await logOut(page);
  await page.goBack();
  await expectLoggedOut(page);

  await fillLogin(page, "other");

  await expectOwnSubjects(page, "other");
});

test("the app name is a link only when logged in", async ({ page }) => {
  await page.goto("/#/login");
  await expect(heading(page, "Log in")).toBeVisible();
  const link = page.getByRole("link", { name: "Study Partner" });
  await expect(page.getByRole("banner").getByText("Study Partner")).toBeVisible();
  await expect(link).toHaveCount(0);
  await register(page);
  await expect(link).toHaveCount(1);
  await logOut(page);
  await expect(link).toHaveCount(0);
});

test("logging in in one tab logs in the other", async ({ page, context }) => {
  await page.goto("/#/login");
  await expect(heading(page, "Log in")).toBeVisible();
  const other = await context.newPage();

  await register(other);

  await expectOwnSubjects(page, "student");
});

test("field errors are live regions that take no room while empty", async ({ page }) => {
  await page.goto("/#/register");
  await expect(heading(page, "Create an account")).toBeVisible();
  const lines = page.getByRole("main").locator('[aria-live="polite"]');
  await expect(lines).toHaveCount(3);
  for (const line of await lines.all()) {
    // Rendered, or a screen reader would not notice text appearing in it.
    await expect(line).toHaveCSS("display", "block");
    await expect(line).toHaveCSS("margin-top", "0px");
    await expect(line).toHaveCSS("margin-bottom", "0px");
    await expect(line).toHaveJSProperty("offsetHeight", 0);
  }

  await page.getByRole("button", { name: "Create account" }).click();

  await expect(lines).toHaveText(["Error: Enter a username.", "Error: Enter a password.", ""]);
});
