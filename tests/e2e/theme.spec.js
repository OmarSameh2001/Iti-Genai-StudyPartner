import { expect, test } from "@playwright/test";

const body = (page) => page.locator("body");

/** What --background resolves to in each mode, so no colour is repeated here. */
async function backgrounds(page) {
  const colours = await page.evaluate(() =>
    Object.fromEntries(
      ["light", "dark"].map((scheme) => {
        const probe = document.createElement("div");
        probe.style.colorScheme = scheme;
        probe.style.backgroundColor = "var(--background)";
        document.body.append(probe);
        const colour = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return [scheme, colour];
      }),
    ),
  );
  expect(colours.light).not.toBe(colours.dark);
  return colours;
}

test("follows the system until a theme is chosen", async ({ page, colorScheme }) => {
  await page.goto("/");
  await expect(page.getByLabel("Theme")).toHaveValue("system");
  await expect(body(page)).toHaveCSS("background-color", (await backgrounds(page))[colorScheme]);
});

for (const choice of ["Light", "Dark"]) {
  test(`${choice} overrides the system and survives a reload`, async ({ page }) => {
    await page.goto("/");
    const background = (await backgrounds(page))[choice.toLowerCase()];
    await page.getByLabel("Theme").selectOption(choice);
    await expect(body(page)).toHaveCSS("background-color", background);
    await page.reload();
    await expect(page.getByLabel("Theme")).toHaveValue(choice.toLowerCase());
    await expect(body(page)).toHaveCSS("background-color", background);
  });
}

test("the saved theme is set before the page body exists", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Theme").selectOption("Dark");
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      window.themeAtBody = document.documentElement.dataset.theme;
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  expect(await page.evaluate(() => window.themeAtBody)).toBe("dark");
});

test("choosing System again goes back to the system setting", async ({ page, colorScheme }) => {
  await page.goto("/");
  await page.getByLabel("Theme").selectOption("Dark");
  await page.getByLabel("Theme").selectOption("System");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
  await expect(body(page)).toHaveCSS("background-color", (await backgrounds(page))[colorScheme]);
});

test("a theme chosen in one tab applies in another", async ({ page, context }) => {
  await page.goto("/");
  const other = await context.newPage();
  await other.goto("/");
  const colours = await backgrounds(other);

  for (const choice of ["Dark", "Light"]) {
    await page.getByLabel("Theme").selectOption(choice);
    await expect(other.getByLabel("Theme")).toHaveValue(choice.toLowerCase());
    await expect(body(other)).toHaveCSS("background-color", colours[choice.toLowerCase()]);
  }
});
