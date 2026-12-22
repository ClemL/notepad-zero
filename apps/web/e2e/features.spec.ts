import { expect, test, type Page } from "@playwright/test";
import { clearStorage, mockPickers, readOpfs, ready, sp, writeOpfs } from "./helpers";

test.beforeEach(async ({ page }) => {
  await mockPickers(page);
  await clearStorage(page);
  await page.reload();
  await ready(page);
});

async function openOpfs(page: Page, name: string): Promise<void> {
  await page.evaluate((n) => (window as unknown as { __openQueue: string[] }).__openQueue.push(n), name);
  await page.keyboard.press("Control+O");
  await expect(page.locator(".sp-tab.active")).toContainText(name);
}

const text = (page: Page) => sp(page).eval<string>("c.getText(c.activeTab.id)");

test("CSV grid edits write back to the text: quoting, multi-line records, add/delete rows, undo, CRLF kept on save", async ({ page }) => {
  await writeOpfs(page, "claims.csv", 'id,name,note\r\n1,"Smith, J",a\r\n2,Lee,"multi\r\nline"\r\n3,Ng,c\r\n');
  await openOpfs(page, "claims.csv");
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await expect(grid.locator(".sp-grid-hcell .name")).toHaveText(["id", "name", "note"]);
  await expect(page.locator(".sp-grid-footer")).toContainText("changes go to the text");

  // Edit a cell: the new value needs quotes; the multi-line field after it keeps its raw text.
  const row2 = grid.locator(".sp-grid-row").nth(1);
  await row2.locator(".sp-grid-cell").nth(2).dblclick();
  await page.getByLabel("Edit cell").fill("Lee, K");
  await page.keyboard.press("Enter");
  await expect.poll(() => text(page)).toBe('id,name,note\n1,"Smith, J",a\n2,"Lee, K","multi\nline"\n3,Ng,c\n');
  expect(await sp(page).eval<boolean>("c.activeTab.dirty")).toBe(true);

  // Typing on a selected cell starts editing with that key; Tab commits and moves right.
  await grid.locator(".sp-grid-row").nth(2).locator(".sp-grid-cell").nth(3).click();
  await page.keyboard.type("z");
  await page.keyboard.press("Tab");
  await expect.poll(() => text(page)).toBe('id,name,note\n1,"Smith, J",a\n2,"Lee, K","multi\nline"\n3,Ng,z\n');

  // Delete the first data row, then add an empty row at the end.
  await grid.locator(".sp-grid-row").nth(0).locator(".sp-grid-cell").nth(1).click();
  await page.getByRole("button", { name: "Delete row(s)" }).click();
  await expect.poll(() => text(page)).toBe('id,name,note\n2,"Lee, K","multi\nline"\n3,Ng,z\n');
  await page.getByRole("button", { name: "+ Row" }).click();
  await expect.poll(() => text(page)).toBe('id,name,note\n2,"Lee, K","multi\nline"\n3,Ng,z\n,,\n');
  await expect(page.locator(".sp-grid-footer")).toContainText("3 of");

  // Undo from the grid reverts the add (one edit = one undo step).
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => text(page)).toBe('id,name,note\n2,"Lee, K","multi\nline"\n3,Ng,z\n');
  await expect(grid.locator(".sp-grid-row")).toHaveCount(2);

  // Paste a TSV block (Excel copy) starting at the selected cell.
  await grid.locator(".sp-grid-row").nth(1).locator(".sp-grid-cell").nth(1).click();
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "30\tNguyen\r\n");
    document.querySelector(".sp-grid")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => text(page)).toBe('id,name,note\n2,"Lee, K","multi\nline"\n30,Nguyen,z\n');

  // Save keeps the file's CRLF line endings.
  await sp(page).eval("c.save()");
  await expect(page.locator(".sp-tab.active.dirty")).toHaveCount(0);
  const saved = String.fromCharCode(...(await readOpfs(page, "claims.csv")));
  expect(saved).toBe('id,name,note\r\n2,"Lee, K","multi\r\nline"\r\n30,Nguyen,z\r\n');
});

test("CSV grid editing is turned off for unbalanced quotes", async ({ page }) => {
  await writeOpfs(page, "bad.csv", 'a,b\n1,"open\n2,x\n');
  await openOpfs(page, "bad.csv");
  await page.keyboard.press("Control+Shift+V");
  await expect(page.locator(".sp-grid-footer")).toContainText("Editing is off");
  await expect(page.getByRole("button", { name: "+ Row" })).toHaveCount(0);
});

test("tail mode follows appended data, handles split CRLF and truncation, and survives a reload", async ({ page }) => {
  await sp(page).eval("c.updateSettings({ tail: { intervalMs: 200 } })");
  await writeOpfs(page, "app.log", "one\n");
  await openOpfs(page, "app.log");
  await page.locator(".sp-statusbar").getByRole("button", { name: "Tail", exact: true }).click();
  await expect(page.locator(".sp-statusbar")).toContainText("● Tail");
  expect(await sp(page).eval<boolean>("c.activeTab.readOnly")).toBe(true);

  await writeOpfs(page, "app.log", "one\ntwo\n");
  await expect.poll(() => text(page)).toBe("one\ntwo\n");
  // A CRLF split across two reads becomes one line break.
  await writeOpfs(page, "app.log", "one\ntwo\nthree\r");
  await expect.poll(() => text(page)).toBe("one\ntwo\nthree");
  await writeOpfs(page, "app.log", "one\ntwo\nthree\r\nfour");
  await expect.poll(() => text(page)).toBe("one\ntwo\nthree\nfour");
  expect(await sp(page).eval<boolean>("c.activeTab.dirty")).toBe(false);

  // Truncation (log rotation) reloads the whole file.
  await writeOpfs(page, "app.log", "fresh\n");
  await expect.poll(() => text(page)).toBe("fresh\n");

  // Saving is refused while following, so the file is never overwritten.
  expect(await sp(page).eval<boolean>("c.save()")).toBe(false);

  await sp(page).eval("c.saveSession()");
  await page.reload();
  await ready(page);
  await expect(page.locator(".sp-statusbar")).toContainText("● Tail");
  await writeOpfs(page, "app.log", "fresh\nafter reload\n");
  await expect.poll(() => text(page)).toBe("fresh\nafter reload\n");

  await page.locator(".sp-statusbar").getByRole("button", { name: "● Tail" }).click();
  await expect(page.locator(".sp-statusbar")).not.toContainText("● Tail");
  expect(await sp(page).eval<boolean>("!!c.activeTab.readOnly")).toBe(false);
});

test("run history keeps the last runs in memory, shows past output and re-runs", async ({ page }) => {
  // The web build has no runner; install a fake one that echoes the script text in two chunks.
  await page.evaluate(() => {
    const c = (window as unknown as { __scratchpad: { platform: Record<string, unknown> } }).__scratchpad;
    c.platform.runner = {
      run(req: { text?: string }) {
        let out: (s: string) => void = () => {};
        let exit: (n: number) => void = () => {};
        setTimeout(() => { out("out: "); out(`${req.text}\n`); exit(req.text?.includes("fail") ? 1 : 0); }, 30);
        return {
          commandLine: Promise.resolve("pwsh -NoProfile -Command -"),
          onStdout: (cb: (s: string) => void) => { out = cb; },
          onStderr: () => {},
          onExit: (cb: (n: number) => void) => { exit = cb; },
          kill: async () => {},
        };
      },
    };
  });
  await sp(page).eval(`c.createTextTab({ title: "a.ps1", text: "first", language: "powershell" })`);
  await sp(page).eval("c.runScript(true)");
  await expect(page.locator(".sp-output-body")).toContainText("out: first");
  await expect(page.locator(".sp-output-body")).toContainText("exit code 0");
  await sp(page).eval(`c.createTextTab({ title: "b.ps1", text: "second fail", language: "powershell" })`);
  await sp(page).eval("c.runScript(true)");
  await expect(page.locator(".sp-output-body")).toContainText("exit code 1");
  // Output chunks without a line break join into one line.
  expect(await sp(page).eval<string[]>("c.state.run.lines.map(l => l.text)")).toEqual(["out: second fail"]);
  expect(await sp(page).eval<number>("c.state.run.history.length")).toBe(2);

  // View the first run from the history list.
  const history = page.getByLabel("Run history");
  const firstId = await sp(page).eval<string>("c.state.run.history[1].id");
  await history.selectOption(firstId);
  await expect(page.locator(".sp-output-body")).toContainText("out: first");
  await expect(page.locator(".sp-output-body")).not.toContainText("second fail");

  // Re-run the viewed entry: same text, new history entry on top.
  await page.getByRole("button", { name: "↻ Re-run" }).click();
  await expect.poll(() => sp(page).eval<number>("c.state.run.history.length")).toBe(3);
  expect(await sp(page).eval<string>("c.state.run.history[0].request.text")).toBe("first");

  // The limit applies, and history never reaches the persisted session.
  await sp(page).eval("c.updateSettings({ run: { ...c.settings.run, historyLimit: 2 } })");
  await sp(page).eval("c.rerun()");
  await expect.poll(() => sp(page).eval<number>("c.state.run.history.length")).toBe(2);
  expect(await sp(page).eval<string>("JSON.stringify(c.snapshot())")).not.toContain("out: first");
  await page.getByRole("button", { name: "Clear history" }).click();
  expect(await sp(page).eval<number>("c.state.run.history.length")).toBe(0);
});

test("CSV grid keeps sort and filter after its own edit", async ({ page }) => {
  await writeOpfs(page, "s.csv", "id,v\n3,c\n1,a\n2,b\n");
  await openOpfs(page, "s.csv");
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await grid.locator(".sp-grid-hlabel", { hasText: "id" }).click();
  await expect(grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(1)).toHaveText("1");
  await grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(2).dblclick();
  await page.getByLabel("Edit cell").fill("A");
  await page.keyboard.press("Enter");
  await expect.poll(() => text(page)).toBe("id,v\n3,c\n1,A\n2,b\n");
  await page.waitForTimeout(400); // past the preview's text debounce
  await expect(grid.locator(".sp-grid-hcell .sort")).toHaveText("▲");
  await expect(grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(2)).toHaveText("A");
});

test("tail mode reloads a file cleared and refilled past its old size between polls", async ({ page }) => {
  await sp(page).eval("c.updateSettings({ tail: { intervalMs: 200 } })");
  await writeOpfs(page, "svc.log", "2026-12-20 old 1\n");
  await openOpfs(page, "svc.log");
  await sp(page).eval("c.toggleTail()");
  await expect(page.locator(".sp-statusbar")).toContainText("● Tail");
  // One write replaces the file with longer content that starts differently: size alone would look like growth.
  await writeOpfs(page, "svc.log", "2026-12-21 new 1\n2026-12-21 new 2\n");
  await expect.poll(() => text(page)).toBe("2026-12-21 new 1\n2026-12-21 new 2\n");
  await writeOpfs(page, "svc.log", "2026-12-21 new 1\n2026-12-21 new 2\n2026-12-21 new 3\n");
  await expect.poll(() => text(page)).toBe("2026-12-21 new 1\n2026-12-21 new 2\n2026-12-21 new 3\n");
});

test("tail mode in large-file mode appends lines to the virtualized view", async ({ page }) => {
  await sp(page).eval("c.updateSettings({ largeFileThresholdMB: 0.0001, tail: { intervalMs: 200 } })"); // ~100 bytes
  const base = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
  await writeOpfs(page, "big.log", base);
  await openOpfs(page, "big.log");
  await expect(page.locator(".sp-large")).toContainText("21 lines");
  await sp(page).eval("c.toggleTail()");
  await expect(page.locator(".sp-large")).toContainText("following (tail)");
  await writeOpfs(page, "big.log", base + "line 21\nline 22\n");
  await expect(page.locator(".sp-large")).toContainText("23 lines");
  await expect(page.locator(".sp-large-line", { hasText: "line 22" })).toBeVisible();
});

test("CSV grid keeps sort and filters after Undo, and renames columns in the header row", async ({ page }) => {
  await writeOpfs(page, "r.csv", "id,state\r\n3,MA\r\n1,NY\r\n2,MA\r\n");
  await openOpfs(page, "r.csv");
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await grid.locator(".sp-grid-hlabel", { hasText: "id" }).click();
  await page.getByPlaceholder("Filter all columns…").fill("MA");
  await expect(page.locator(".sp-grid-footer")).toContainText("2 of 3 rows");
  await expect(grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(1)).toHaveText("2");

  await grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(2).dblclick();
  await page.getByLabel("Edit cell").fill("MA2");
  await page.keyboard.press("Enter");
  await expect.poll(() => text(page)).toBe("id,state\n3,MA\n1,NY\n2,MA2\n");
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => text(page)).toBe("id,state\n3,MA\n1,NY\n2,MA\n");
  // The reload after Undo keeps the sort indicator, the filter and the sorted order.
  await expect(grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(2)).toHaveText("MA");
  await expect(grid.locator(".sp-grid-hcell .sort")).toHaveText("▲");
  await expect(page.getByPlaceholder("Filter all columns…")).toHaveValue("MA");
  await expect(page.locator(".sp-grid-footer")).toContainText("2 of 3 rows");
  await expect(grid.locator(".sp-grid-row").first().locator(".sp-grid-cell").nth(1)).toHaveText("2");

  // Rename a column: the header line changes, quoting applies, and the file keeps CRLF on save.
  await page.getByRole("button", { name: "Rename column state" }).click();
  await page.getByLabel("Column name").fill("US state, code");
  await page.keyboard.press("Enter");
  await expect.poll(() => text(page)).toBe('id,"US state, code"\n3,MA\n1,NY\n2,MA\n');
  await expect(grid.locator(".sp-grid-hcell .name")).toHaveText(["id", "US state, code"]);
  await sp(page).eval("c.save()");
  expect(String.fromCharCode(...(await readOpfs(page, "r.csv")))).toBe('id,"US state, code"\r\n3,MA\r\n1,NY\r\n2,MA\r\n');

  // Without a header row there is nothing to rename.
  await page.getByLabel("Header row").uncheck();
  await expect(grid.locator(".sp-grid-hcell .name").first()).toHaveText("Column 1");
  await expect(page.getByRole("button", { name: /^Rename column/ })).toHaveCount(0);
});

test("CSV grid stays in step when Undo follows a grid edit within the preview debounce", async ({ page }) => {
  await writeOpfs(page, "u.csv", "id,v\n1,a\n2,b\n");
  await openOpfs(page, "u.csv");
  await page.keyboard.press("Control+Shift+V");
  const grid = page.locator(".sp-grid");
  await expect(grid.locator(".sp-grid-row")).toHaveCount(2);
  // Make the tab dirty first: a clean-to-dirty switch would refresh the preview text by itself.
  await grid.locator(".sp-grid-row").nth(0).locator(".sp-grid-cell").nth(2).dblclick();
  await page.getByLabel("Edit cell").fill("A");
  await page.keyboard.press("Enter");
  await expect.poll(() => text(page)).toBe("id,v\n1,A\n2,b\n");
  await page.waitForTimeout(200); // let the preview text catch up
  // Add a row and undo it in the same task, a few milliseconds apart (well inside the 50 ms text debounce).
  await page.evaluate(async () => {
    const c = (window as unknown as { __scratchpad: { activeTab: { id: string }; getText(id: string): string } }).__scratchpad;
    const id = c.activeTab.id;
    const before = c.getText(id);
    const btn = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
    btn("+ Row").click();
    while (c.getText(id) === before) await new Promise((r) => setTimeout(r, 1));
    btn("Undo").click();
  });
  await expect.poll(() => text(page)).toBe("id,v\n1,A\n2,b\n");
  await expect(grid.locator(".sp-grid-row")).toHaveCount(2);
  // The next edit lands on the right line.
  await grid.locator(".sp-grid-row").nth(1).locator(".sp-grid-cell").nth(2).dblclick();
  await page.getByLabel("Edit cell").fill("B");
  await page.keyboard.press("Enter");
  await expect.poll(() => text(page)).toBe("id,v\n1,A\n2,B\n");
});
