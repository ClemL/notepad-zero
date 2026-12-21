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
  await expect(dialog(page).getByRole("heading", { level: 3 })).toContainText(["Editor", "File", "Edit", "Search", "View"]);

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

  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("menuitem", { name: /^Find/ }).first()).toHaveText("FindCtrl+F");
  await expect(page.getByRole("menuitem", { name: /^Go to Line/ })).toHaveText("Go to Line…Ctrl+G");
  await page.keyboard.press("Escape");

  await page.click(".monaco-editor .view-lines");
  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Type a command" });
  await expect(palette).toBeVisible();
  await palette.getByRole("textbox").fill("Search: Replace");
  await expect(palette.getByRole("option").first()).toContainText("Ctrl+H");
});

test("buttons name their keys in their tooltips", async ({ page }) => {
  await expect(page.getByRole("button", { name: "New tab" })).toHaveAttribute("title", "New tab (Ctrl+N or Alt+N)");
  await expect(page.locator(".sp-tab.active .sp-tab-close, .sp-tab[aria-selected='true'] .sp-tab-close").first()).toHaveAttribute("title", "Close (Ctrl+W or Ctrl+F4)");
  await expect(page.locator(".sp-statusbar").getByRole("button").first()).toHaveAttribute("title", "Problems (Ctrl+Shift+M)");
});
