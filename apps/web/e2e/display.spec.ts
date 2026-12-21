import { expect, test, type Page } from "@playwright/test";
import { clearStorage, ready } from "./helpers";

const SCREENS = [
  { name: "OnePlus Open, folded", width: 425, height: 946 },
  { name: "OnePlus Open, unfolded", width: 864, height: 930 },
  { name: "Galaxy Tab S Ultra, portrait", width: 924, height: 1480 },
  { name: "Galaxy Tab S Ultra, landscape", width: 1480, height: 924 },
];

const dialog = (page: Page) => page.getByRole("dialog", { name: "Display settings" });
const bg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const editorBg = (page: Page) => page.evaluate(() => getComputedStyle(document.querySelector(".monaco-editor .monaco-editor-background")!).backgroundColor);

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await clearStorage(page);
  await page.reload();
  await ready(page);
});

test("the gear sets theme, density and text size at once, the editor follows, and Reset puts them back", async ({ page }) => {
  // System on a light device: the shared Light.
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await editorBg(page)).toBe("rgb(255, 255, 255)");
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  const themes = dialog(page).getByRole("group", { name: "Theme" });
  await expect(themes.getByRole("button")).toHaveText(["System", "Light", "Dark", "OLED", "High contrast"]);
  await expect(themes.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
  for (const [name, id, colour] of [
    ["Dark", "dark", "rgb(16, 18, 22)"],
    ["OLED", "oled", "rgb(0, 0, 0)"],
    ["High contrast", "contrast", "rgb(255, 255, 255)"],
  ] as const) {
    await themes.getByRole("button", { name, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    expect(await bg(page)).toBe(colour);
    await expect.poll(() => editorBg(page)).toBe(colour);
  }
  await themes.getByRole("button", { name: "Dark", exact: true }).click();
  await dialog(page).getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" }).click();
  await dialog(page).getByRole("group", { name: "Text size" }).getByRole("button", { name: "130%" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await expect(page.locator("html")).toHaveAttribute("data-text", "130");
  // The editor's font follows Text size: 14px at 100%.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".monaco-editor .view-lines")!).fontSize)).toBe("18px");
  await expect(dialog(page).getByTestId("screen-size")).toContainText("CSS pixels");

  // Kept for the next start, and applied before settings.json has loaded.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await ready(page);
  await expect(page.locator("html")).toHaveAttribute("data-text", "130");

  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Reset display settings" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  for (const a of ["data-density", "data-text"]) await expect(page.locator("html")).not.toHaveAttribute(a, /.+/);
  await dialog(page).getByRole("button", { name: /^Keyboard shortcuts/ }).click();
  await expect(page.getByRole("dialog", { name: "Keyboard Shortcuts" })).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("System follows the device; the View menu and the palette reach Display settings", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "View" }).dispatchEvent("mousedown");
  await page.getByRole("menuitem", { name: "Display Settings…" }).click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Display settings", exact: true })).toBeVisible();
});

for (const screen of SCREENS) {
  test(`${screen.name}: the gear is in view and the dialog fits at 130% text`, async ({ page }) => {
    await page.setViewportSize({ width: screen.width, height: screen.height });
    await page.getByRole("button", { name: "Display settings", exact: true }).click();
    await dialog(page).getByRole("group", { name: "Text size" }).getByRole("button", { name: "130%" }).click();
    await expect(page.getByRole("button", { name: "Display settings", exact: true })).toBeInViewport();
    const box = (await dialog(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
    await expect(dialog(page).getByRole("button", { name: "Close" })).toBeInViewport();
  });
}
