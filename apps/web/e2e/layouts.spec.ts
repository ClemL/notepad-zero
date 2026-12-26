import { expect, test, type Page } from "@playwright/test";
import { clearStorage, dropFile, ready, sp } from "./helpers";

const CSV = "PharmacyId,Name,Zip,Claims\n1001,Harbor Pharmacy,02474,412\n1002,Main St Drug,03060,387\n1003,Lakeside Rx,02903,\n";
const MD = "# Release 4.2\n\nLeading zeros stay.\n\n- [x] Run the import\n- [ ] Send the summary\n";

const setting = (page: Page, group: string, name: string) =>
  page.getByRole("dialog", { name: "Display settings" }).getByRole("group", { name: group }).getByRole("button", { name, exact: true });
const openSettings = (page: Page) => page.getByRole("button", { name: "Display settings", exact: true }).click();
async function choose(page: Page, group: string, name: string) {
  await openSettings(page);
  await setting(page, group, name).click();
  await page.keyboard.press("Escape");
}
const text = (page: Page) => sp(page).eval<string>("c.getText(c.state.activeId)");
const fold = (page: Page) => page.setViewportSize({ width: 425, height: 946 });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await clearStorage(page);
  await page.reload();
  await ready(page);
});

test("Document list replaces the tabs, filters, previews, keeps the menus, and is remembered", async ({ page }) => {
  await dropFile(page, "claims.sql", "\n-- Monthly paid claims\nSELECT 1;\n");
  await choose(page, "Layout", "Document list");
  await expect(page.locator(".sp-tabbar")).toHaveCount(0);
  const files = page.getByRole("list", { name: "Open files" });
  const loose = page.getByRole("list", { name: "Not saved to a file" });
  await expect(files.getByRole("listitem")).toHaveCount(1);
  await expect(files.getByRole("listitem")).toContainText("-- Monthly paid claims");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("claims.sql");

  // The row follows what is typed, and shows that it is not saved.
  await loose.getByRole("button", { name: /^new 1/ }).click();
  await page.locator(".monaco-editor").first().click();
  await page.keyboard.type("call about labels");
  await expect(loose.getByRole("listitem")).toContainText("call about labels");
  await expect(loose.getByRole("img", { name: "Unsaved changes" })).toBeVisible();

  await page.getByRole("searchbox", { name: "Filter open files" }).fill("claims");
  await expect(loose).toHaveCount(0);
  await expect(files.getByRole("listitem")).toHaveCount(1);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await expect(page.getByRole("menu", { name: "File" })).toBeVisible();
  await page.keyboard.press("Alt+v");
  await page.getByRole("menuitem", { name: "Switch File…" }).click();
  await page.getByRole("dialog", { name: "2 open files" }).getByRole("button", { name: /^claims\.sql/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("claims.sql");

  await page.waitForTimeout(300);
  await page.reload();
  await expect(page.getByRole("complementary", { name: "Open files" })).toBeVisible();
  await openSettings(page);
  await page.getByRole("button", { name: "Reset display settings" }).click();
  await expect(page.locator(".sp-tabbar")).toBeVisible();
});

test("Text and grid shows a CSV both ways, and the selected cell marks its line", async ({ page }) => {
  await dropFile(page, "pharmacies.csv", CSV);
  await expect(page.getByRole("grid")).toHaveCount(0);
  // A file already open follows the choice.
  await choose(page, "Layout", "Text and grid");
  await expect(page.getByRole("grid")).toBeVisible();
  await expect(page.locator(".monaco-editor").first()).toBeVisible();
  await page.getByRole("gridcell", { name: "387" }).click();
  const mark = page.locator(".sp-source-line");
  await expect(mark).toHaveCount(1);
  const line = page.locator(".view-line", { hasText: "Main St Drug" });
  expect(Math.abs((await mark.boundingBox())!.y - (await line.boundingBox())!.y)).toBeLessThan(2);
  const summary = page.getByLabel("Selected column");
  await expect(summary).toContainText("Claims, row 2");
  await expect(summary).toContainText("799");
  await expect(summary).toContainText("Empty1");

  // Sorted, the mark still finds the row's own line.
  await page.getByRole("columnheader", { name: "Claims" }).locator(".sp-grid-hlabel").click();
  await page.getByRole("gridcell", { name: "412" }).click();
  await expect.poll(async () => Math.abs(((await mark.boundingBox())?.y ?? 0) - (await page.locator(".view-line", { hasText: "Harbor" }).boundingBox())!.y)).toBeLessThan(2);

  const views = page.getByRole("group", { name: "View" });
  await views.getByRole("button", { name: "Text" }).click();
  await expect(page.getByRole("grid")).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await views.getByRole("button", { name: "Grid" }).click();
  await expect(page.locator(".sp-pane-editor")).toBeHidden();
});

test("Text and grid marks the line of a JSON value", async ({ page }) => {
  await choose(page, "Layout", "Text and grid");
  await dropFile(page, "orders.json", '[\n  { "id": 1, "city": "Lowell" },\n  {\n    "id": 2,\n    "city": "Medford"\n  }\n]\n');
  await page.getByRole("gridcell", { name: "Medford" }).click();
  await expect.poll(async () => Math.abs(((await page.locator(".sp-source-line").boundingBox())?.y ?? 0) - (await page.locator(".view-line", { hasText: "Medford" }).boundingBox())!.y)).toBeLessThan(2);
});

test("Markdown opens as text and page with a toolbar that adds tasks and tables", async ({ page }) => {
  await sp(page).eval(`c.newUntitled(${JSON.stringify(MD)}, 'markdown')`);
  await expect(page.locator(".sp-markdown h1")).toHaveText("Release 4.2");
  const bar = page.getByRole("toolbar", { name: "Markdown" });
  await page.locator(".view-line", { hasText: "Send the summary" }).click();
  await bar.getByRole("button", { name: "Task" }).click();
  await expect.poll(() => text(page)).toContain("- [x] Send the summary");
  await bar.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => text(page)).toContain("- [ ] Send the summary");
  await bar.getByRole("button", { name: "Redo" }).click();
  await page.locator(".view-line", { hasText: "Leading zeros" }).click();
  await bar.getByRole("button", { name: "Table" }).click();
  await page.keyboard.type("State");
  await expect.poll(() => text(page)).toContain("Leading zeros stay.\n\n| State | Column 2 | Column 3 |\n| --- | --- | --- |");
  await expect(page.locator(".sp-markdown th").first()).toHaveText("State");
  await bar.getByRole("button", { name: "Read" }).click();
  await expect(page.locator(".sp-pane-editor")).toBeHidden();

  await choose(page, "Markdown files", "Like other files");
  await expect(bar).toHaveCount(0);
  await sp(page).eval("c.newUntitled('# Plain', 'markdown')");
  await expect(page.locator(".sp-markdown")).toHaveCount(0);
});

test("Folding the phone switches to one bar, a file sheet and a key row; unfolding goes back", async ({ page }) => {
  await sp(page).eval(`c.newUntitled(${JSON.stringify(MD)}, 'markdown')`);
  await fold(page);
  await expect(page.locator(".sp-tabbar, .sp-statusbar")).toHaveCount(0);
  await expect(page.getByRole("toolbar", { name: "Markdown" })).toHaveCount(0);
  await expect(page.locator(".sp-markdown")).toHaveCount(0);
  await expect(page.locator(".minimap")).toBeHidden();

  await page.locator(".view-line", { hasText: "Leading zeros" }).click();
  await page.keyboard.press("End");
  await page.getByRole("button", { name: "Insert braces" }).click();
  await page.keyboard.type("x");
  await expect.poll(() => text(page)).toContain("stay.{x}");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.locator(".sp-markdown h1")).toBeVisible();
  await expect(page.getByRole("toolbar", { name: "Insert a character" })).toHaveCount(0);
  await page.getByRole("button", { name: "Write", exact: true }).click();

  await page.getByRole("button", { name: /^new 2/ }).click();
  const sheet = page.getByRole("dialog", { name: "2 open files" });
  await expect(sheet).toBeVisible();
  // Android's Back closes the sheet, not the app.
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await page.getByRole("button", { name: /^new 2/ }).click();
  await sheet.getByRole("button", { name: /^new 1/ }).click();
  await expect(page.getByRole("button", { name: /^new 1/ })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("button", { name: "View", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Problems" })).toBeAttached();
  await page.keyboard.press("Escape");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(425);

  await page.setViewportSize({ width: 864, height: 930 });
  await expect(page.locator(".sp-tabbar")).toBeVisible();
  await fold(page);
  await choose(page, "Small screens", "Same layout");
  await expect(page.locator(".sp-tabbar")).toBeVisible();
});

test("every layout keeps its controls inside the window at 130% text", async ({ page }) => {
  await sp(page).eval(`c.newUntitled(${JSON.stringify(MD)}, 'markdown')`);
  await dropFile(page, "pharmacies.csv", CSV);
  await sp(page).eval("c.updateSettings({ textSize: '130' })");
  for (const layout of ["tabs", "list", "data"]) {
    await sp(page).eval(`c.updateSettings({ layout: '${layout}' })`);
    for (const [width, height] of [[425, 946], [864, 930], [924, 1480], [1480, 924]]) {
      await page.setViewportSize({ width, height });
      for (const name of ["pharmacies.csv", "new 2"]) {
        await sp(page).eval(`c.activate(c.state.tabs.find((t) => t.title === '${name}').id)`);
        await expect(page.getByRole("button", { name: "Display settings", exact: true })).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${layout} ${width} ${name}`).toBeLessThanOrEqual(width);
        if (width > 640 && name === "new 2") await expect(page.getByRole("group", { name: "View" }).getByRole("button", { name: "Read" })).toBeInViewport({ ratio: 1 });
      }
    }
  }
});
