import { test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { PHONE, glide, openPage, recordGif, shot, typeSlowly } from "./kit";

/**
 * The pictures in docs/: `pnpm build`, then `pnpm docs:images`. Every file below is made up here; no line
 * comes from a real script, report or extract.
 */

const VIEW = { width: 1200, height: 720 };

const FILES: Record<string, string> = {
  "claims-report.sql": [
    "-- Monthly paid claims by pharmacy",
    "SELECT *",
    "FROM dbo.Claims c WITH (NOLOCK)",
    "JOIN dbo.Pharmacies p ON p.PharmacyId = c.PharmacyId",
    "WHERE c.FillDate >= '2026-11-01'",
    "  AND c.FillDate < '2026-12-01';",
    "",
    "SELECT p.Name, COUNT(*) AS Claims, SUM(c.Paid) AS Paid",
    "FROM dbo.Claims AS c",
    "JOIN dbo.Pharmacies AS p ON p.PharmacyId = c.PharmacyId",
    "GROUP BY p.Name",
    "ORDER BY Paid DESC;",
    "",
    "DELETE FROM dbo.ClaimsStaging",
    "",
  ].join("\r\n"),
  "Export-Claims.ps1": [
    "param(",
    "    [Parameter(Mandatory)] [string] $Month,",
    "    [string] $OutFolder = '.\\results'",
    ")",
    "",
    "$rows = Import-Csv \"$OutFolder\\claims_$Month.csv\"",
    "$rows | ? { $_.State -eq 'MA' } | % {",
    "    Write-Host $_.ClaimId",
    "}",
    "",
  ].join("\r\n"),
  "release-notes.md": [
    "# Release 4.2",
    "",
    "Claims import now keeps leading zeros. See AB#2242.",
    "",
    "## Checklist",
    "",
    "- [x] Run the import against the test extract",
    "- [x] Compare totals with last month",
    "- [ ] Send the summary to the team",
    "",
    "## Totals",
    "",
    "| State | Claims | Paid |",
    "|---|---:|---:|",
    "| MA | 1,204 | $48,310.22 |",
    "| NH | 387 | $15,902.10 |",
    "| RI | 251 | $9,877.45 |",
    "",
    "## Flow",
    "",
    "```mermaid",
    "flowchart LR",
    "  extract[Extract] --> clean[Clean] --> load[Load] --> report[Report]",
    "```",
    "",
  ].join("\n"),
  "pharmacies.csv": [
    "PharmacyId,Name,City,State,Zip,Claims,Paid",
    "1001,Harbor Pharmacy,Arlington,MA,02474,412,16210.55",
    "1002,Main St Drug,Nashua,NH,03060,387,15902.10",
    "1003,Lakeside Rx,Providence,RI,02903,251,9877.45",
    "1004,Riverside Pharmacy,Hartford,CT,06103,198,8120.00",
    "1005,Elm Street Apothecary,Medford,MA,02155,344,13544.80",
    "1006,Northgate Pharmacy,Lowell,MA,01852,448,18554.87",
    "1007,Bayview Drug,Warwick,RI,02886,0,",
    "1008,Oak Hill Pharmacy,Manchester,NH,03101,129,5011.32",
    "",
  ].join("\r\n"),
  "orders.json": JSON.stringify(
    {
      batch: "2026-11",
      items: [
        { id: 1, member: "M0030410", ndc: "00093-7146-56", address: { city: "Arlington", state: "MA" } },
        { id: 2, member: "M0030423", ndc: "00591-0543-01", address: { city: "Nashua", state: "NH" } },
        { id: 3, member: "M0030436", ndc: "00093-1058-01", address: { city: "Providence", state: "RI" }, rush: true },
      ],
    },
    null,
    2,
  ),
};

/** Replaces the OS pickers with Origin Private File System handles, as e2e/helpers.ts does. */
async function start(page: Page, files: string[]) {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__openQueue = [] as string[];
    w.showOpenFilePicker = async () => {
      const root = await navigator.storage.getDirectory();
      const names = (w.__openQueue as string[]).splice(0);
      return Promise.all(names.map((n) => root.getFileHandle(n)));
    };
  });
  await page.goto("/");
  await page.evaluate(async (files) => {
    const dbs = await indexedDB.databases();
    await Promise.all(dbs.map((d) => new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = () => r(null); })));
    const root = await navigator.storage.getDirectory();
    for (const [name, text] of Object.entries(files)) {
      const h = await root.getFileHandle(name, { create: true });
      const wr = await h.createWritable();
      await wr.write(text);
      await wr.close();
    }
  }, Object.fromEntries(files.map((f) => [f, FILES[f]!])));
  await page.reload();
  await ready(page);
  for (const f of files) {
    await page.evaluate((n) => (window as unknown as { __openQueue: string[] }).__openQueue.push(n), f);
    await page.keyboard.press("Control+O");
    // Not by the tab: a phone shows the file's name in its bar instead.
    await page.waitForFunction((n) => (window as unknown as { __scratchpad: { activeTab?: { title: string } } }).__scratchpad.activeTab?.title === n, f);
  }
  // The untitled tab the app starts with.
  await page.evaluate(() => {
    const c = (window as unknown as { __scratchpad: { state: { tabs: { id: string; title: string }[] }; closeTab(id: string): unknown } }).__scratchpad;
    const first = c.state.tabs.find((t) => t.title === "new 1");
    if (first && c.state.tabs.length > 1) void c.closeTab(first.id);
  });
  await page.waitForTimeout(800);
}

async function ready(page: Page) {
  await page.waitForSelector(".monaco-editor");
  await page.waitForFunction(() => !!(window as unknown as { __scratchpad?: unknown }).__scratchpad);
}

async function tab(page: Page, name: string) {
  await page.locator(".sp-tab", { hasText: name }).click();
  await page.waitForTimeout(500);
}

const ALL = ["claims-report.sql", "Export-Claims.ps1", "release-notes.md", "pharmacies.csv", "orders.json"];

test("editor, lint and menus", async ({ browser }) => {
  const page = await openPage(browser, { viewport: VIEW, colorScheme: "light" });
  await start(page, ALL);
  await tab(page, "claims-report.sql");
  await page.keyboard.press("Control+Shift+M");
  await page.locator(".sp-problems li").first().waitFor();
  await page.waitForTimeout(500);
  await shot(page, "editor");
  await shot(page.locator(".sp-statusbar"), "status-bar");

  await tab(page, "Export-Claims.ps1");
  await page.waitForTimeout(1200);
  await shot(page, "powershell");

  for (const name of ["File", "View"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await page.waitForTimeout(300);
    const menu = (await page.getByRole("menu").boundingBox())!;
    await shot(page, `menu-${name.toLowerCase()}`, { clip: { x: Math.max(0, menu.x - 20), y: 0, width: menu.width + 40, height: menu.y + menu.height + 16 } });
    await page.keyboard.press("Escape");
  }

  await page.click(".monaco-editor .view-lines");
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("lines");
  await page.waitForTimeout(400);
  await shot(page, "palette", { clip: { x: VIEW.width / 2 - 380, y: 0, width: 760, height: 460 } });
  await page.keyboard.press("Escape");
  await page.close();
});

test("viewers", async ({ browser }) => {
  const page = await openPage(browser, { viewport: VIEW, colorScheme: "light" });
  await start(page, ALL);
  await tab(page, "release-notes.md");
  await page.locator(".sp-markdown h1").waitFor();
  await page.waitForTimeout(1500);
  await shot(page, "markdown");

  await tab(page, "pharmacies.csv");
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await grid.locator(".sp-grid-hcell .name").first().waitFor();
  await grid.locator(".sp-grid-hlabel", { hasText: "Paid" }).click();
  await grid.locator(".sp-grid-hlabel", { hasText: "Paid" }).click();
  await grid.locator(".sp-grid-hcell", { hasText: "Claims" }).locator(".sp-grid-stats-btn").click();
  await page.waitForTimeout(500);
  await shot(page, "csv-grid");
  await page.keyboard.press("Escape");

  await tab(page, "orders.json");
  await page.keyboard.press("Control+Shift+V");
  await page.locator(".sp-grid .sp-grid-cell", { hasText: '[{"id"' }).dblclick();
  await page.locator(".sp-grid .sp-grid-cell", { hasText: "Providence" }).click();
  await page.waitForTimeout(500);
  await shot(page, "json-grid");
  await page.close();
});

test("search, compare and dialogs", async ({ browser }) => {
  const page = await openPage(browser, { viewport: VIEW, colorScheme: "light" });
  await start(page, ALL);
  await tab(page, "claims-report.sql");
  await page.keyboard.press("Control+Shift+F");
  const find = page.getByLabel("Find in files");
  await find.fill("PharmacyId");
  await find.press("Enter");
  await page.waitForTimeout(1200);
  await shot(page, "find-in-tabs");
  await page.locator(".sp-panel").getByRole("button", { name: "×" }).first().click();

  await page.evaluate(() => {
    const c = (window as unknown as { __scratchpad: { newUntitled(t: string, l: string): void } }).__scratchpad;
    c.newUntitled("PharmacyId,Name,City,State\r\n1001,Harbor Pharmacy,Arlington,MA\r\n1002,Main St Drug,Nashua,NH\r\n1003,Lakeside Rx,Providence,RI\r\n", "plaintext");
    c.newUntitled("PharmacyId,Name,City,State\r\n1001,Harbor Pharmacy,Arlington,MA\r\n1002,Main Street Drug,Nashua,NH\r\n1003,Lakeside Rx,Providence,RI\r\n1004,Riverside Pharmacy,Hartford,CT\r\n", "plaintext");
  });
  await page.keyboard.press("Alt+D");
  await page.keyboard.type("new 2");
  await page.keyboard.press("Enter");
  await page.locator(".sp-diff").waitFor();
  await page.waitForTimeout(1200);
  await shot(page, "compare");

  await page.getByRole("button", { name: "Display settings", exact: true }).click();
  await page.waitForTimeout(400);
  await shot(page.getByRole("dialog", { name: "Display settings" }), "display-settings");
  await page.keyboard.press("Escape");
  await page.keyboard.press("F1");
  await page.waitForTimeout(400);
  await shot(page.getByRole("dialog", { name: "Keyboard Shortcuts" }), "shortcuts");
  await page.close();
});

test("dark and phone", async ({ browser }) => {
  const dark = await openPage(browser, { viewport: VIEW, colorScheme: "dark" });
  await start(dark, ALL);
  await tab(dark, "Export-Claims.ps1");
  await dark.waitForTimeout(800);
  await shot(dark, "theme-dark");
  await dark.close();

  const phone = await openPage(browser, { viewport: PHONE, isMobile: true, hasTouch: true, colorScheme: "light" });
  await start(phone, ["release-notes.md"]);
  await phone.waitForTimeout(800);
  await shot(phone, "phone");
  await phone.close();
});

test("layouts", async ({ browser }) => {
  const page = await openPage(browser, { viewport: VIEW, colorScheme: "light" });
  await start(page, ALL);
  const layout = async (id: string) => {
    await page.evaluate((id) => (window as unknown as { __scratchpad: { updateSettings(p: object): void } }).__scratchpad.updateSettings({ layout: id }), id);
    await page.waitForTimeout(500);
  };
  await tab(page, "claims-report.sql");
  await layout("list");
  await shot(page, "layout-list");
  await layout("tabs");
  await tab(page, "pharmacies.csv");
  await layout("data");
  await page.locator(".sp-grid .sp-grid-cell", { hasText: "Medford" }).click();
  await page.waitForTimeout(500);
  await shot(page, "layout-data");
  await page.close();
});

test("gif: first run", async ({ browser }) => {
  await recordGif(
    browser,
    "first-run",
    async (page, ready_) => {
      await page.goto("/");
      await page.evaluate(async () => {
        const dbs = await indexedDB.databases();
        await Promise.all(dbs.map((d) => new Promise((r) => { const q = indexedDB.deleteDatabase(d.name!); q.onsuccess = q.onerror = q.onblocked = () => r(null); })));
      });
      await page.reload();
      await ready(page);
      await page.waitForTimeout(600);
      await ready_();
      await page.waitForTimeout(500);
      const lines = page.locator(".monaco-editor .view-lines");
      await glide(page, lines);
      await lines.click();
      await typeSlowly(page, "riverside pharmacy\nharbor pharmacy\nlakeside rx\nmain st drug", 35);
      await page.waitForTimeout(600);
      await page.keyboard.press("Control+Shift+P");
      await page.waitForTimeout(300);
      await typeSlowly(page, "sort lines asc", 60);
      await page.waitForTimeout(700);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(900);
      await page.keyboard.press("Control+A");
      await page.keyboard.press("Control+Shift+P");
      await page.waitForTimeout(300);
      await typeSlowly(page, "title case", 60);
      await page.waitForTimeout(700);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(1800);
    },
    { viewport: { width: 1100, height: 640 }, extra: { colorScheme: "light" } },
  );
});

test("gif: CSV grid", async ({ browser }) => {
  await recordGif(
    browser,
    "csv-grid",
    async (page, ready_) => {
      await start(page, ["pharmacies.csv"]);
      await ready_();
      await page.waitForTimeout(700);
      await page.keyboard.press("Control+Shift+V");
      const grid = page.locator(".sp-grid");
      await grid.locator(".sp-grid-hcell .name").first().waitFor();
      await page.waitForTimeout(1000);
      const paid = grid.locator(".sp-grid-hlabel", { hasText: "Paid" });
      await glide(page, paid);
      await paid.click();
      await page.waitForTimeout(500);
      await paid.click();
      await page.waitForTimeout(900);
      const filter = page.getByPlaceholder("Filter all columns…");
      await glide(page, filter);
      await filter.click();
      await typeSlowly(page, "MA", 120);
      await page.waitForTimeout(900);
      const stats = grid.locator(".sp-grid-hcell", { hasText: "Claims" }).locator(".sp-grid-stats-btn");
      await glide(page, stats);
      await stats.click();
      await page.waitForTimeout(2000);
    },
    { viewport: { width: 1100, height: 640 }, extra: { colorScheme: "light" } },
  );
});

