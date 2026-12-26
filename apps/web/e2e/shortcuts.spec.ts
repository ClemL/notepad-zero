import { expect, test, type Page } from "@playwright/test";
import { clearStorage, ready, sp } from "./helpers";

test.beforeEach(async ({ page }) => {
  await clearStorage(page);
  await page.reload();
  await ready(page);
});

const dialog = (page: Page) => page.getByRole("dialog", { name: "Keyboard Shortcuts" });
const row = (page: Page, label: string) => dialog(page).locator("dl > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) });

test("F1 opens Keyboard Shortcuts from the editor, by section, with a filter; Esc returns to the editor", async ({ page }) => {
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("abc");
  await page.keyboard.press("F1");
  await expect(dialog(page)).toBeVisible();
  // Monaco's own F1 command list stays closed: F1 is this list's key.
  await expect(page.locator(".quick-input-widget:visible")).toHaveCount(0);
  for (const [label, keys] of [
    ["Keyboard Shortcuts", "F1"],
    ["Command Palette…", "Ctrl+Shift+P"],
    ["New", "Ctrl+N or Alt+N"],
    ["Save", "Ctrl+S"],
    ["Find", "Ctrl+F"],
    ["Replace", "Ctrl+H"],
    ["Move Line Up", "Alt+Up"],
    ["Undo", "Ctrl+Z"],
    ["Redo", "Ctrl+Y or Ctrl+Shift+Z"],
  ]) {
    await expect(row(page, label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).toHaveText(`${label}${keys}`);
  }
  await expect(dialog(page).getByRole("heading", { level: 3 })).toContainText(["Everywhere", "Editor", "File", "Edit", "Search", "View"]);

  await page.getByLabel("Filter shortcuts").fill("ctrl+h");
  await expect(dialog(page).locator("dt")).toContainText(["Replace"]);
  await expect(row(page, "Save")).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await page.keyboard.type("d");
  expect(await sp(page).eval<string>("c.getText(c.state.activeId)")).toBe("abcd");
});

test("Help › Keyboard Shortcuts names F1; menus and the palette name the editor's own keys", async ({ page }) => {
  await page.getByRole("button", { name: "Help" }).click();
  const item = page.getByRole("menuitem", { name: /^Keyboard Shortcuts/ });
  await expect(item).toContainText("F1");
  await item.click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(dialog(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^Find/ }).first()).toHaveText("FindCtrl+F");
  await expect(page.getByRole("menuitem", { name: /^Go to Line/ })).toHaveText("Go to Line…Ctrl+G");
  await page.keyboard.press("Escape");

  await page.click(".monaco-editor .view-lines");
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("Search: Replace");
  await expect(palette.getByRole("option").first()).toContainText("Ctrl+H");
});

test("buttons name their keys in their tooltips", async ({ page }) => {
  await expect(page.getByRole("button", { name: "New tab" })).toHaveAttribute("title", "New tab (Ctrl+N or Alt+N)");
  await expect(page.locator(".sp-tab.active .sp-tab-close, .sp-tab[aria-selected='true'] .sp-tab-close").first()).toHaveAttribute("title", "Close (Ctrl+W or Ctrl+F4)");
  await expect(page.locator(".sp-statusbar").getByRole("button").first()).toHaveAttribute("title", "Problems (Ctrl+Shift+M)");
});

test("Ctrl+K, / and ? work outside the editor, and type inside it", async ({ page }) => {
  const palette = page.getByRole("dialog", { name: "Command palette" });
  const gear = page.getByRole("button", { name: "Display settings", exact: true });
  for (const key of ["Control+k", "/"]) {
    await gear.focus();
    await page.keyboard.press(key);
    await expect(palette).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
  }
  await gear.focus();
  await page.keyboard.press("?");
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("/?");
  expect(await sp(page).eval<string>("c.getText(c.state.activeId)")).toBe("/?");
  await page.getByRole("button", { name: "Search or run a command" }).click();
  await page.keyboard.type("theme: paper");
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "paper");
});

test("Alt+letter opens a menu; arrows, letters and Enter run an item on the editor's selection", async ({ page }) => {
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("b");
  await page.keyboard.press("Enter");
  await page.keyboard.type("a");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Alt+f");
  await expect(page.getByRole("menu", { name: "File" })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  const edit = page.getByRole("menu", { name: "Edit" });
  await expect(edit).toBeVisible();
  await page.keyboard.press("s");
  await expect(edit.locator(".active")).toHaveText("Sort Lines Ascending");
  await page.keyboard.press("Enter");
  await expect(edit).toHaveCount(0);
  expect((await sp(page).eval<string>("c.getText(c.state.activeId)")).replace(/\r/g, "")).toBe("a\nb");
  // Alt+N, D and Z stay New, Compare and Word Wrap.
  await page.keyboard.press("Alt+n");
  await expect(page.locator(".sp-tab")).toHaveCount(2);
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("Back closes the palette, the shortcuts and Display settings, and the text stays", async ({ page }) => {
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("kept");
  for (const [name, open] of [
    ["Command palette", () => page.keyboard.press("Control+Shift+P")],
    ["Keyboard Shortcuts", () => page.keyboard.press("F1")],
    ["Display settings", () => page.getByRole("button", { name: "Display settings", exact: true }).click()],
  ] as const) {
    await open();
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  expect(await sp(page).eval<string>("c.getText(c.state.activeId)")).toBe("kept");
});
