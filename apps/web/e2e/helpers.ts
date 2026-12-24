import type { Page } from "@playwright/test";

/**
 * Replaces the OS file pickers with Origin Private File System handles so FSA flows (open, save, save-as,
 * reopen after reload) run headless. OPFS handles are real FileSystemFileHandles: createWritable,
 * IndexedDB persistence and queryPermission behave like picked files (permission is always granted).
 */
export async function mockPickers(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__openQueue = [] as string[];
    w.__saveQueue = [] as string[];
    w.showOpenFilePicker = async () => {
      const root = await navigator.storage.getDirectory();
      const names = (w.__openQueue as string[]).splice(0);
      return Promise.all(names.map((n) => root.getFileHandle(n)));
    };
    w.showSaveFilePicker = async (opts?: { suggestedName?: string }) => {
      const root = await navigator.storage.getDirectory();
      const name = (w.__saveQueue as string[]).shift() ?? opts?.suggestedName ?? "saved.txt";
      return root.getFileHandle(name, { create: true });
    };
  });
}

export async function writeOpfs(page: Page, name: string, bytes: number[] | string): Promise<void> {
  await page.evaluate(async ({ name, bytes }) => {
    const root = await navigator.storage.getDirectory();
    const h = await root.getFileHandle(name, { create: true });
    const wr = await h.createWritable();
    await wr.write(typeof bytes === "string" ? bytes : new Uint8Array(bytes));
    await wr.close();
  }, { name, bytes });
}

export async function readOpfs(page: Page, name: string): Promise<number[]> {
  return page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const f = await (await root.getFileHandle(name)).getFile();
    return [...new Uint8Array(await f.arrayBuffer())];
  }, name);
}

export async function ready(page: Page): Promise<void> {
  await page.waitForSelector(".sp-tab");
  await page.waitForSelector(".monaco-editor");
  await page.waitForFunction(() => !!(window as unknown as { __scratchpad?: unknown }).__scratchpad);
}

export async function clearStorage(page: Page): Promise<void> {
  await page.goto("/");
  await page.evaluate(async () => {
    localStorage.clear();
    const dbs = await indexedDB.databases();
    await Promise.all(dbs.map((d) => new Promise((r) => { const req = indexedDB.deleteDatabase(d.name!); req.onsuccess = req.onerror = req.onblocked = () => r(null); })));
    const root = await navigator.storage.getDirectory();
    for await (const [name] of (root as unknown as { entries(): AsyncIterable<[string, unknown]> }).entries()) await root.removeEntry(name, { recursive: true });
  });
}

/** Drops a synthetic file onto the app (no handle → read-only until first save). */
export async function dropFile(page: Page, name: string, content: string): Promise<void> {
  await page.evaluate(({ name, content }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([content], name, { type: "text/plain" }));
    const target = document.querySelector(".sp-app")!;
    target.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { name, content });
}

export const sp = (page: Page) => ({
  eval: <T>(fn: string) => page.evaluate(`(() => { const c = window.__scratchpad; return (${fn}); })()`) as Promise<T>,
});
