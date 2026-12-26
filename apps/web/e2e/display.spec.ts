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

test("the gear sets theme, density, text size and button size at once, the editor follows, and Reset puts them back", async ({ page }) => {
  // System on a light device: the shared Light.
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await editorBg(page)).toBe("rgb(255, 255, 255)");
  const gear = page.getByRole("button", { name: "Display settings", exact: true });
  await expect(gear).toHaveAttribute("title", /button size/i);
  await gear.click();
  await expect(dialog(page).locator(".sp-display-legend")).toHaveText(["Theme", "Layout", "Header", "Density", "Text size", "Button size", "Markdown files", "Small screens", "This screen"]);
  const themes = dialog(page).getByRole("group", { name: "Theme" });
  await expect(themes.getByRole("button")).toHaveText(["System", "Light", "Dark", "OLED", "High contrast", "Terminal", "Paper", "Fluent"]);
  await expect(themes.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
  const buttons = dialog(page).getByRole("group", { name: "Button size" });
  await expect(buttons.getByRole("button")).toHaveText(["Auto", "Medium", "Small"]);
  await expect(buttons.getByRole("button", { name: "Auto" })).toHaveAttribute("aria-pressed", "true");
  for (const [name, id, colour] of [
    ["Dark", "dark", "rgb(16, 18, 22)"],
    ["OLED", "oled", "rgb(0, 0, 0)"],
    ["High contrast", "contrast", "rgb(255, 255, 255)"],
    ["Terminal", "terminal", "rgb(15, 17, 21)"],
    ["Paper", "paper", "rgb(255, 253, 248)"],
    ["Fluent", "fluent", "rgb(31, 31, 31)"],
  ] as const) {
    await themes.getByRole("button", { name, exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", id);
    expect(await bg(page)).toBe(colour);
    await expect.poll(() => editorBg(page)).toBe(colour);
  }
  await themes.getByRole("button", { name: "Dark", exact: true }).click();
  await dialog(page).getByRole("group", { name: "Density" }).getByRole("button", { name: "Compact" }).click();
  await dialog(page).getByRole("group", { name: "Text size" }).getByRole("button", { name: "130%" }).click();
  await buttons.getByRole("button", { name: "Small" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-density", "compact");
  await expect(page.locator("html")).toHaveAttribute("data-text", "130");
  await expect(page.locator("html")).toHaveAttribute("data-buttons", "small");
  // The editor's font follows Text size: 14px at 100%.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.querySelector(".monaco-editor .view-lines")!).fontSize)).toBe("18px");
  await expect(dialog(page).getByTestId("screen-size")).toContainText("CSS pixels");

  // Kept for the next start, and applied before settings.json has loaded.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("html")).toHaveAttribute("data-buttons", "small");
  await ready(page);
  await expect(page.locator("html")).toHaveAttribute("data-text", "130");
  await expect(page.locator("html")).toHaveAttribute("data-buttons", "small");

  await gear.click();
  await dialog(page).getByRole("button", { name: "Reset display settings" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  for (const a of ["data-header", "data-density", "data-text", "data-buttons"]) await expect(page.locator("html")).not.toHaveAttribute(a, /.+/);
  await expect(dialog(page).getByRole("group", { name: "Button size" }).getByRole("button", { name: "Auto" })).toHaveAttribute("aria-pressed", "true");
  await dialog(page).getByRole("button", { name: /^Keyboard shortcuts/ }).click();
  await expect(page.getByRole("dialog", { name: "Keyboard Shortcuts" })).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("Header: Compact slims the bars, leaves the search icon, and is kept", async ({ page }) => {
  const height = async () => (await page.locator(".sp-menubar").boundingBox())!.height + (await page.locator(".sp-tabbar").boundingBox())!.height;
  const before = await height();
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await dialog(page).getByRole("group", { name: "Header" }).getByRole("button", { name: "Compact" }).click();
  await page.keyboard.press("Escape");
  expect(await height()).toBeLessThan(before);
  await expect(page.getByText("Search or run a command…")).toBeHidden();
  await expect(page.getByRole("button", { name: "Search or run a command" })).toBeVisible();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-header", "compact");
});

test("Button size caps Cozy controls at 32px for Medium and shrinks controls to 24px for Small", async ({ page }) => {
  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  const density = dialog(page).getByRole("group", { name: "Density" });
  const buttons = dialog(page).getByRole("group", { name: "Button size" });
  const closeBtn = dialog(page).getByRole("button", { name: "Close" });

  await density.getByRole("button", { name: "Cozy" }).click();
  const cozyAutoHeight = (await closeBtn.boundingBox())!.height;
  expect(cozyAutoHeight).toBeGreaterThanOrEqual(36);

  await buttons.getByRole("button", { name: "Medium" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-buttons", "medium");
  const cozyMediumHeight = (await closeBtn.boundingBox())!.height;
  expect(cozyMediumHeight).toBeLessThanOrEqual(32.5);
  expect(cozyMediumHeight).toBeLessThan(cozyAutoHeight);

  await buttons.getByRole("button", { name: "Small" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-buttons", "small");
  const smallHeight = (await closeBtn.boundingBox())!.height;
  expect(smallHeight).toBeGreaterThanOrEqual(24);
  expect(smallHeight).toBeLessThanOrEqual(25);
  expect(smallHeight).toBeLessThan(cozyMediumHeight);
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
    await page.keyboard.press("Escape");
    for (const key of ["Alt+e", "Alt+v", "Alt+h"]) {
      await page.keyboard.press(key);
      const menu = (await page.getByRole("menu").boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(screen.width);
      expect((await page.locator(".sp-menubar").boundingBox())!.x).toBe(0);
      await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: "Display settings", exact: true }).click();
    const box = (await dialog(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
    await expect(dialog(page).getByRole("button", { name: "Close" })).toBeInViewport();
  });
}
