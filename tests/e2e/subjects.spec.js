import { expect, test } from "@playwright/test";
import { readStore, signInAs } from "./helpers.js";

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
  await expect(dialog(page)).toContainText("its files will be deleted");
  await expect(dialog(page)).toHaveAccessibleDescription(/"Databases" and its files will be deleted/);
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
