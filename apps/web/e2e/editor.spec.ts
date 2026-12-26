import { expect, test } from "@playwright/test";
import { clearStorage, dropFile, mockPickers, readOpfs, ready, sp, writeOpfs } from "./helpers";

test.beforeEach(async ({ page }) => {
  await mockPickers(page);
  await clearStorage(page);
  await page.reload();
  await ready(page);
});

test("unsaved untitled tabs survive a reload (session restore)", async ({ page }) => {
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("unsaved buffer one");
  await page.keyboard.press("Alt+N"); // new tab (Ctrl+N is reserved by the browser)
  await expect(page.locator(".sp-tab")).toHaveCount(2);
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("second buffer");
  // Session is flushed on blur/visibility change; force it like a tab switch would.
  await sp(page).eval("c.saveSession()");
  await page.reload();
  await ready(page);
  await expect(page.locator(".sp-tab")).toHaveCount(2);
  await expect(page.locator(".sp-tab.dirty")).toHaveCount(2);
  const texts = await sp(page).eval<string[]>("c.state.tabs.map(t => c.getText(t.id))");
  expect(texts).toEqual(["unsaved buffer one", "second buffer"]);
});

test("open, edit and save a file through the File System Access API, preserving encoding and EOL", async ({ page }) => {
  // UTF-16 LE with BOM, CRLF line endings
  const content = "Name\r\nCaf\u00e9\r\n";
  const bytes = [0xff, 0xfe, ...[...content].flatMap((ch) => [ch.charCodeAt(0) & 0xff, ch.charCodeAt(0) >> 8])];
  await writeOpfs(page, "notes.txt", bytes);
  await page.evaluate(() => (window as unknown as { __openQueue: string[] }).__openQueue.push("notes.txt"));
  await page.keyboard.press("Control+O");
  await expect(page.locator(".sp-tab.active")).toContainText("notes.txt");
  await expect(page.locator(".sp-statusbar")).toContainText("UTF-16 LE");
  await expect(page.locator(".sp-statusbar")).toContainText("Windows (CRLF)");
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("added");
  await expect(page.locator(".sp-tab.active.dirty")).toHaveCount(1);
  await page.keyboard.press("Control+S");
  await expect(page.locator(".sp-tab.active.dirty")).toHaveCount(0);
  const saved = await readOpfs(page, "notes.txt");
  expect(saved.slice(0, 2)).toEqual([0xff, 0xfe]);
  const text = String.fromCharCode(...saved.slice(2).filter((_, i) => i % 2 === 0));
  expect(text).toBe("Name\r\nCaf\u00e9\r\nadded");

  // The file tab comes back after a reload (persisted handle), not as a copy.
  await sp(page).eval("c.saveSession()");
  await page.reload();
  await ready(page);
  await expect(page.locator(".sp-tab.active")).toContainText("notes.txt");
  expect(await sp(page).eval<boolean>("c.activeTab.dirty")).toBe(false);
  expect(await sp(page).eval<string>("c.getText(c.activeTab.id)")).toBe("Name\nCaf\u00e9\nadded");
});

test("save-as converts encoding and EOL", async ({ page }) => {
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("a\nb");
  await sp(page).eval("(c.setEol('LF'), c.convertEncoding('utf-8-bom'))");
  await page.evaluate(() => (window as unknown as { __saveQueue: string[] }).__saveQueue.push("out.txt"));
  await page.keyboard.press("Control+S");
  await expect(page.locator(".sp-tab.active")).toContainText("out.txt");
  expect(await readOpfs(page, "out.txt")).toEqual([0xef, 0xbb, 0xbf, 0x61, 0x0a, 0x62]);
});

test("Replace All in all open tabs: one undoable edit per tab with counts", async ({ page }) => {
  await sp(page).eval("(c.newUntitled('foo bar foo'), c.newUntitled('no match here'), c.newUntitled('FOO'))");
  await page.keyboard.press("Control+Shift+H");
  const form = page.locator(".sp-panel .sp-fif");
  await form.getByPlaceholder("Find").fill("foo");
  await form.getByPlaceholder("Replace with").fill("baz");
  await form.getByRole("button", { name: "Replace All in All Open Tabs" }).click();
  await expect(page.locator(".sp-panel")).toContainText("Total: 3 replacement(s)");
  const texts = await sp(page).eval<string[]>("c.state.tabs.map(t => c.getText(t.id))");
  expect(texts.slice(1)).toEqual(["baz bar baz", "no match here", "baz"]);
  // Undo restores one tab in one step.
  await page.locator(".sp-tab", { hasText: "new 2" }).click();
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.press("Control+Z");
  expect(await sp(page).eval<string>("c.getText(c.activeTab.id)")).toBe("foo bar foo");
});

test("T-SQL and PowerShell lint diagnostics appear in Problems", async ({ page }) => {
  await sp(page).eval("c.newUntitled('DELETE FROM dbo.Claims\\nSELECT * FROM t WITH (NOLOCK)', 'sql')");
  await page.keyboard.press("Control+Shift+M");
  await expect(page.locator(".sp-problems li")).toHaveCount(3);
  await expect(page.locator(".sp-problems")).toContainText("SP002");
  await sp(page).eval("c.newUntitled('gci | % { Write-Host $_ }', 'powershell')");
  await expect(page.locator(".sp-problems")).toContainText("PSAvoidUsingCmdletAliases");
  await expect(page.locator(".sp-problems")).toContainText("PSAvoidUsingWriteHost");
});

test("Markdown preview renders GFM, sanitizes HTML, and links work items", async ({ page }) => {
  await sp(page).eval(`c.newUntitled('# Title\\n\\n- [x] done\\n\\nSee AB#2242 and #17.\\n\\n<script>window.__pwned=1</script><img src=x onerror="window.__pwned=2">\\n\\n| a | b |\\n|---|---|\\n| 1 | 2 |', 'markdown')`);
  // Markdown opens as Both; the shortcut goes on to the text alone, then the page alone.
  await expect(page.locator(".sp-markdown h1")).toHaveText("Title");
  await page.keyboard.press("Control+Shift+V");
  await expect(page.locator(".sp-markdown")).toHaveCount(0);
  await page.keyboard.press("Control+Shift+V");
  const md = page.locator(".sp-markdown");
  await expect(md.locator("h1")).toHaveText("Title");
  await expect(md.locator("input[type=checkbox][checked]")).toHaveCount(1);
  await expect(md.locator("table td")).toHaveCount(2);
  // No organization is built in: work items link once settings name one.
  await expect(md.locator("a.sp-workitem")).toHaveCount(0);
  await sp(page).eval("c.updateSettings({ azureDevOps: { linkWorkItems: true, organization: 'fabrikamrx', project: 'Org' } })");
  await expect(md.locator("a.sp-workitem").first()).toHaveAttribute("href", "https://dev.azure.com/fabrikamrx/Org/_workitems/edit/2242");
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
});

test("JSON grid: union of keys, flattening, drill-down path", async ({ page }) => {
  await sp(page).eval(`c.newUntitled(JSON.stringify({ items: [{ id: 1, name: 'a', address: { city: 'Boston' } }, { id: 2, extra: true }] }), 'json')`);
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await expect(grid.locator(".sp-grid-hcell").nth(1)).toContainText("key");
  await grid.locator(".sp-grid-cell", { hasText: '[{"id"' }).dblclick();
  await expect(page.locator(".sp-breadcrumb")).toContainText(".items");
  await expect(grid.locator(".sp-grid-hcell .name")).toHaveText(["id", "name", "address.city", "extra"]);
  await grid.locator(".sp-grid-cell", { hasText: "Boston" }).click();
  await expect(page.locator(".sp-grid-footer")).toContainText("$.items[0].address.city");
});

test("CSV grid: delimiter sniffing, sort, filter, stats", async ({ page }) => {
  await dropFile(page, "claims.csv", "id;amount;state\n3;10.5;MA\n1;2;NY\n2;;MA\n");
  await expect(page.locator(".sp-tab.active")).toContainText("claims.csv");
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await expect(grid.locator(".sp-grid-hcell .name")).toHaveText(["id", "amount", "state"]);
  await grid.locator(".sp-grid-hlabel", { hasText: "id" }).click();
  await expect(grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(1)).toHaveText("1");
  await page.getByPlaceholder("Filter all columns…").fill("MA");
  await expect(page.locator(".sp-grid-footer")).toContainText("2 of 3 rows");
  await grid.locator(".sp-grid-hcell", { hasText: "amount" }).locator(".sp-grid-stats-btn").click();
  await expect(page.locator(".sp-grid-stats")).toContainText("Nulls/empty");
});

test("50 MB CSV opens in large-file mode and renders in the grid without freezing the UI", async ({ page }) => {
  test.setTimeout(180_000);
  // Long-task observer: record the longest main-thread block while the file loads and parses.
  await page.evaluate(() => {
    const w = window as unknown as { __maxLongTask: number };
    w.__maxLongTask = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__maxLongTask = Math.max(w.__maxLongTask, e.duration); }).observe({ type: "longtask", buffered: false });
  });
  await page.evaluate(() => {
    const rows: string[] = ["claim_id,ndc,pharmacy_npi,qty,amount,fill_date,state"];
    let size = rows[0].length;
    let i = 0;
    while (size < 50 * 1024 * 1024) {
      const r = `${i},${String(10000000000 + (i % 99991))},${1000000000 + (i % 7919)},${i % 90},${(i % 10000) / 100},2026-${String(1 + (i % 12)).padStart(2, "0")}-15,${["MA", "NY", "CT", "RI"][i % 4]}`;
      rows.push(r);
      size += r.length + 1;
      i++;
    }
    const dt = new DataTransfer();
    dt.items.add(new File([rows.join("\n")], "big.csv", { type: "text/csv" }));
    const target = document.querySelector(".sp-app")!;
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  });
  await page.evaluate(() => { (window as unknown as { __maxLongTask: number }).__maxLongTask = 0; });
  await expect(page.locator(".sp-tab.active")).toContainText("big.csv", { timeout: 60_000 });
  await expect(page.locator(".sp-grid-footer")).toContainText("rows", { timeout: 120_000 });
  const footer = await page.locator(".sp-grid-footer").innerText();
  const longest = await page.evaluate(() => (window as unknown as { __maxLongTask: number }).__maxLongTask);
  console.log(`grid footer: ${footer.replace(/\n/g, " ")}; longest main-thread task after drop: ${Math.round(longest)} ms`);
  // Scroll deep into the grid; rows page in from the worker.
  await page.locator(".sp-grid").evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
  await expect(page.locator(".sp-grid-row .sp-grid-cell.rownum").first()).not.toHaveText("1");
  expect(longest).toBeLessThan(1500);
});

test("command palette lists and runs commands", async ({ page }) => {
  await page.keyboard.press("Control+Shift+P");
  await expect(page.locator(".sp-quickpick input")).toBeFocused();
  await page.keyboard.type("upper");
  await expect(page.locator(".sp-quickpick li.active")).toContainText("UPPERCASE");
  await page.keyboard.press("Escape");
  await page.click(".monaco-editor .view-lines");
  await page.keyboard.type("b\na\nc");
  await page.keyboard.press("Control+Shift+P");
  await expect(page.locator(".sp-quickpick input")).toBeFocused();
  await page.keyboard.type("Sort Lines Ascending");
  await page.keyboard.press("Enter");
  expect(await sp(page).eval<string>("c.getText(c.activeTab.id)")).toBe("a\nb\nc");
});

test("compare two tabs opens a diff tab", async ({ page }) => {
  await sp(page).eval("(c.newUntitled('one\\ntwo'), c.newUntitled('one\\nthree'))");
  await page.keyboard.press("Alt+D");
  await expect(page.locator(".sp-quickpick input")).toBeFocused();
  await page.keyboard.type("new 2");
  await page.keyboard.press("Enter");
  await expect(page.locator(".sp-tab.active")).toContainText("↔");
  await expect(page.locator(".sp-diff")).toContainText("1 change(s)");
});
