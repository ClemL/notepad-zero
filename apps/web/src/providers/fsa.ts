import { createStore, get, set, del, keys } from "idb-keyval";
import { FileNotFoundError, PermissionRequiredError, type FileRef, type FileSystemProvider } from "@scratchpad/core";

type Handle = FileSystemFileHandle | FileSystemDirectoryHandle;

/** Persisted FileSystemHandles (structured-cloneable), so recent files and session tabs survive reloads. */
const handleDb = createStore("scratchpad-handles", "handles");

function rid(): string {
  return crypto.randomUUID();
}

function isNotFound(e: unknown): boolean {
  return e instanceof DOMException && (e.name === "NotFoundError" || e.name === "NotReadableError");
}

/**
 * File System Access API provider (Chromium: Edge, Chrome). Files are read and written in place.
 * Files dropped from the OS without a handle (or opened via <input>) are read-only until the first
 * save, which asks for a location once and then writes in place.
 */
export class FsaFileSystemProvider implements FileSystemProvider {
  readonly canPickFolders = true;
  readonly canWatch = false;
  readonly canWriteInPlace = true;
  readonly canRestoreRefs = true;
  private readonly handles = new Map<string, Handle>();
  private readonly files = new Map<string, File>();
  private readonly persisted = new Set<string>();
  private externalListeners = new Set<(refs: FileRef[]) => void>();
  private pendingExternal: FileRef[] = [];

  constructor() {
    const lq = (window as unknown as { launchQueue?: { setConsumer(cb: (p: { files: FileSystemFileHandle[] }) => void): void } }).launchQueue;
    // PWA file_handlers: files opened from Explorer arrive here (spec §4.1).
    lq?.setConsumer(async (params) => {
      if (!params.files?.length) return;
      const refs = await Promise.all(params.files.map((h) => this.register(h)));
      if (this.externalListeners.size) for (const l of this.externalListeners) l(refs);
      else this.pendingExternal.push(...refs);
    });
  }

  private async register(h: Handle, path?: string): Promise<FileRef> {
    for (const [id, existing] of this.handles) {
      if (existing.kind === h.kind && (await existing.isSameEntry(h))) return { id, name: h.name, kind: h.kind, path };
    }
    const id = rid();
    this.handles.set(id, h);
    return { id, name: h.name, kind: h.kind, path };
  }

  /** Called by the session store for tab and recent-file refs. */
  async persist(id: string): Promise<void> {
    if (this.persisted.has(id)) return;
    const h = this.handles.get(id);
    if (!h) return;
    await set(id, h, handleDb);
    this.persisted.add(id);
  }

  /** Drops persisted handles that no tab or recent entry references anymore. */
  async prune(keep: Set<string>): Promise<void> {
    for (const k of (await keys(handleDb)) as string[]) if (!keep.has(k)) { await del(k, handleDb); this.persisted.delete(k); }
  }

  private async handle(ref: FileRef): Promise<Handle | undefined> {
    let h = this.handles.get(ref.id);
    if (!h) {
      h = await get<Handle>(ref.id, handleDb);
      if (h) { this.handles.set(ref.id, h); this.persisted.add(ref.id); }
    }
    return h;
  }

  async open(opts?: { multiple?: boolean }): Promise<FileRef[]> {
    try {
      const hs = await window.showOpenFilePicker({ multiple: opts?.multiple ?? true });
      return Promise.all(hs.map((h) => this.register(h)));
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return [];
      throw e;
    }
  }

  async readBytes(ref: FileRef): Promise<Uint8Array> {
    const f = this.files.get(ref.id);
    if (f) return new Uint8Array(await f.arrayBuffer());
    const h = await this.handle(ref);
    if (!h || h.kind !== "file") throw new FileNotFoundError(ref);
    const perm = await h.queryPermission({ mode: "read" });
    if (perm !== "granted") throw new PermissionRequiredError(ref);
    try {
      const file = await h.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (e) {
      if (isNotFound(e)) throw new FileNotFoundError(ref);
      throw e;
    }
  }

  /** Tail mode: File snapshots are cheap, so this reads the current size and slices from `offset`. */
  async readFrom(ref: FileRef, offset: number, headLength = 0): Promise<{ bytes: Uint8Array; size: number; head?: Uint8Array }> {
    if (this.files.has(ref.id)) throw new Error("A dropped file is a snapshot and cannot be followed. Open it with File > Open instead.");
    const h = await this.handle(ref);
    if (!h || h.kind !== "file") throw new FileNotFoundError(ref);
    if ((await h.queryPermission({ mode: "read" })) !== "granted") throw new PermissionRequiredError(ref);
    try {
      const file = await h.getFile();
      // One File snapshot for head and data, so both describe the same version of the file.
      const bytes = file.size > offset ? new Uint8Array(await file.slice(offset).arrayBuffer()) : new Uint8Array(0);
      const head = headLength ? new Uint8Array(await file.slice(0, headLength).arrayBuffer()) : undefined;
      return { bytes, size: file.size, head };
    } catch (e) {
      if (isNotFound(e)) throw new FileNotFoundError(ref);
      throw e;
    }
  }

  async writeBytes(ref: FileRef, bytes: Uint8Array): Promise<void> {
    let h = await this.handle(ref);
    if (!h && this.files.has(ref.id)) {
      // First save of a dropped file without a handle: pick a location once, keep the same ref id.
      const picked = await window.showSaveFilePicker({ suggestedName: ref.name });
      this.handles.set(ref.id, picked);
      this.files.delete(ref.id);
      h = picked;
    }
    if (!h || h.kind !== "file") throw new FileNotFoundError(ref);
    if ((await h.queryPermission({ mode: "readwrite" })) !== "granted") {
      if ((await h.requestPermission({ mode: "readwrite" })) !== "granted") throw new PermissionRequiredError(ref);
    }
    const w = await h.createWritable();
    await w.write(bytes as unknown as BufferSource);
    await w.close();
  }

  async saveAs(bytes: Uint8Array, suggestedName: string): Promise<FileRef | null> {
    let h: FileSystemFileHandle;
    try { h = await window.showSaveFilePicker({ suggestedName }); }
    catch (e) { if (e instanceof DOMException && e.name === "AbortError") return null; throw e; }
    const w = await h.createWritable();
    await w.write(bytes as unknown as BufferSource);
    await w.close();
    return this.register(h);
  }

  async pickFolder(): Promise<FileRef | null> {
    try {
      const h = await window.showDirectoryPicker({ mode: "readwrite" });
      const ref = await this.register(h, h.name);
      await this.persist(ref.id);
      return ref;
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return null;
      throw e;
    }
  }

  async *listFolder(ref: FileRef, opts?: { recursive?: boolean; signal?: AbortSignal }): AsyncIterable<FileRef> {
    const root = await this.handle(ref);
    if (!root || root.kind !== "directory") throw new FileNotFoundError(ref);
    if ((await root.queryPermission({ mode: "read" })) !== "granted" && (await root.requestPermission({ mode: "readwrite" })) !== "granted") throw new PermissionRequiredError(ref);
    const base = ref.path ?? ref.name;
    const stack: { dir: FileSystemDirectoryHandle; path: string }[] = [{ dir: root, path: base }];
    while (stack.length) {
      const { dir, path } = stack.pop()!;
      for await (const entry of (dir as unknown as { values(): AsyncIterable<Handle> }).values()) {
        if (opts?.signal?.aborted) return;
        const p = `${path}/${entry.name}`;
        const id = `${ref.id}:${p}`;
        this.handles.set(id, entry);
        yield { id, name: entry.name, kind: entry.kind, path: p };
        if (opts?.recursive && entry.kind === "directory") stack.push({ dir: entry, path: p });
      }
    }
  }

  async child(dir: FileRef, name: string): Promise<FileRef | null> {
    const h = await this.handle(dir);
    if (!h || h.kind !== "directory") return null;
    try {
      const f = await h.getFileHandle(name);
      return this.register(f, `${dir.path ?? dir.name}/${name}`);
    } catch { return null; }
  }

  async resolve(id: string): Promise<FileRef | null> {
    const h = await this.handle({ id, name: "" });
    return h ? { id, name: h.name, kind: h.kind } : null;
  }

  async ensurePermission(ref: FileRef, mode: "read" | "readwrite"): Promise<boolean> {
    const h = await this.handle(ref);
    if (!h) return false;
    if ((await h.queryPermission({ mode })) === "granted") return true;
    return (await h.requestPermission({ mode })) === "granted";
  }

  onExternalOpen(cb: (refs: FileRef[]) => void): () => void {
    this.externalListeners.add(cb);
    if (this.pendingExternal.length) { const p = this.pendingExternal; this.pendingExternal = []; cb(p); }
    return () => this.externalListeners.delete(cb);
  }

  async fromDataTransfer(dt: DataTransfer): Promise<FileRef[]> {
    const out: FileRef[] = [];
    const items = [...dt.items].filter((i) => i.kind === "file");
    const withHandles = await Promise.all(items.map(async (i) => {
      const getter = (i as unknown as { getAsFileSystemHandle?: () => Promise<Handle | null> }).getAsFileSystemHandle;
      const h = getter ? await getter.call(i).catch(() => null) : null;
      return { h, file: i.getAsFile() };
    }));
    for (const { h, file } of withHandles) {
      if (h && h.kind === "file") out.push(await this.register(h));
      else if (file) { const id = rid(); this.files.set(id, file); out.push({ id, name: file.name, kind: "file" }); }
    }
    return out;
  }
}

/**
 * Fallback for browsers without the File System Access API (Firefox, Safari):
 * open via <input type="file">, save via download. Tab contents are kept in the session instead of handles.
 */
export class InputFileSystemProvider implements FileSystemProvider {
  readonly canPickFolders = false;
  readonly canWatch = false;
  readonly canWriteInPlace = false;
  readonly canRestoreRefs = false;
  private readonly files = new Map<string, File>();

  open(opts?: { multiple?: boolean }): Promise<FileRef[]> {
    return new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = opts?.multiple ?? true;
      input.dataset.scratchpadOpen = "1";
      input.style.display = "none";
      input.onchange = () => {
        const refs = [...(input.files ?? [])].map((f) => { const id = rid(); this.files.set(id, f); return { id, name: f.name, kind: "file" as const }; });
        input.remove();
        resolve(refs);
      };
      input.oncancel = () => { input.remove(); resolve([]); };
      document.body.appendChild(input);
      input.click();
    });
  }

  async readBytes(ref: FileRef): Promise<Uint8Array> {
    const f = this.files.get(ref.id);
    if (!f) throw new FileNotFoundError(ref);
    return new Uint8Array(await f.arrayBuffer());
  }

  async writeBytes(ref: FileRef, bytes: Uint8Array): Promise<void> {
    download(bytes, ref.name);
  }

  async saveAs(bytes: Uint8Array, suggestedName: string): Promise<FileRef | null> {
    const name = window.prompt("Save as (the file is downloaded):", suggestedName);
    if (!name) return null;
    download(bytes, name);
    return { id: rid(), name, kind: "file" };
  }

  async fromDataTransfer(dt: DataTransfer): Promise<FileRef[]> {
    return [...dt.files].map((f) => { const id = rid(); this.files.set(id, f); return { id, name: f.name, kind: "file" as const }; });
  }
}

function download(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart]));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function hasFileSystemAccess(): boolean {
  return typeof window !== "undefined" && "showOpenFilePicker" in window && "showDirectoryPicker" in window;
}
