import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  FileNotFoundError,
  type Diagnostic,
  type EnvBackup,
  type EnvScope,
  type EnvStore,
  type EnvVar,
  type FileRef,
  type FileSystemProvider,
  type Linter,
  type Platform,
  type ReplacePreview,
  type RunHandle,
  type RunRequest,
  type Runner,
  type ScriptParameter,
  type SearchHit,
  type SearchProvider,
  type SearchQuery,
  type SessionState,
  type SessionStore,
  type SqlConnectionInfo,
  type SqlRunner,
} from "@scratchpad/core";
import { createWebLinters, type WebLinter } from "@scratchpad/lint-web";

/**
 * Desktop host (Tauri 2). All file access goes through Rust commands that enforce the picked-paths scope
 * (spec §6.1). Search/replace, the PowerShell runner, registry access and the JSON-RPC helpers live in Rust.
 */

const isWindows = navigator.userAgent.includes("Windows");
const samePath = (a: string, b: string) => (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b);

export function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

export function refFromPath(path: string, kind: "file" | "directory" = "file"): FileRef {
  return { id: path, name: basename(path), path, kind };
}

function mapError(e: unknown, ref: FileRef): Error {
  const msg = typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
  if (msg.startsWith("ENOENT")) return new FileNotFoundError(ref);
  return new Error(msg);
}

// ------------------------------------------------------------------------------------------ file system

class TauriFileSystemProvider implements FileSystemProvider {
  readonly canPickFolders = true;
  readonly canWatch = true;
  readonly canWriteInPlace = true;
  readonly canRestoreRefs = true;
  private watchers = new Map<string, Set<() => void>>();
  private changeListener: Promise<() => void> | null = null;

  async open(opts?: { multiple?: boolean }): Promise<FileRef[]> {
    const paths = await invoke<string[]>("fs_open_dialog", { multiple: opts?.multiple ?? true });
    return paths.map((p) => refFromPath(p));
  }

  async readBytes(ref: FileRef): Promise<Uint8Array> {
    try {
      return new Uint8Array(await invoke<ArrayBuffer>("fs_read", { path: ref.path ?? ref.id }));
    } catch (e) {
      throw mapError(e, ref);
    }
  }

  async readFrom(ref: FileRef, offset: number, headLength = 0): Promise<{ bytes: Uint8Array; size: number; head?: Uint8Array }> {
    try {
      const buf = await invoke<ArrayBuffer>("fs_read_from", { path: ref.path ?? ref.id, offset, headLen: headLength });
      // Layout: file length (u64 LE), head length H (u32 LE), H head bytes, then the data from `offset`.
      const view = new DataView(buf);
      const size = Number(view.getBigUint64(0, true));
      const h = view.getUint32(8, true);
      return { size, head: headLength ? new Uint8Array(buf, 12, h) : undefined, bytes: new Uint8Array(buf, 12 + h) };
    } catch (e) {
      throw mapError(e, ref);
    }
  }

  async writeBytes(ref: FileRef, bytes: Uint8Array): Promise<void> {
    try {
      await invoke("fs_write", bytes, { headers: { "x-path": encodeURIComponent(ref.path ?? ref.id) } });
    } catch (e) {
      throw mapError(e, ref);
    }
  }

  async saveAs(bytes: Uint8Array, suggestedName: string): Promise<FileRef | null> {
    const path = await invoke<string | null>("fs_save_dialog", { suggestedName });
    if (!path) return null;
    const ref = refFromPath(path);
    await this.writeBytes(ref, bytes);
    return ref;
  }

  async pickFolder(): Promise<FileRef | null> {
    const path = await invoke<string | null>("fs_pick_folder");
    return path ? refFromPath(path, "directory") : null;
  }

  async *listFolder(ref: FileRef, opts?: { recursive?: boolean; signal?: AbortSignal }): AsyncIterable<FileRef> {
    const stack = [ref.path ?? ref.id];
    while (stack.length) {
      const dir = stack.pop()!;
      const entries = await invoke<{ name: string; path: string; kind: "file" | "directory" }[]>("fs_list_dir", { path: dir });
      for (const e of entries) {
        if (opts?.signal?.aborted) return;
        yield refFromPath(e.path, e.kind);
        if (opts?.recursive && e.kind === "directory") stack.push(e.path);
      }
    }
  }

  watch(ref: FileRef, onChange: () => void): () => void {
    const path = ref.path ?? ref.id;
    if (!this.changeListener) {
      this.changeListener = listen<string>("file-changed", (ev) => {
        for (const [p, set] of this.watchers) if (samePath(p, ev.payload)) set.forEach((cb) => cb());
      });
    }
    let set = this.watchers.get(path);
    if (!set) {
      set = new Set();
      this.watchers.set(path, set);
      void invoke("fs_watch", { path }).catch(() => {});
    }
    set.add(onChange);
    return () => {
      const s = this.watchers.get(path);
      if (!s) return;
      s.delete(onChange);
      if (s.size === 0) {
        this.watchers.delete(path);
        void invoke("fs_unwatch", { path }).catch(() => {});
      }
    };
  }

  async ensurePermission(): Promise<boolean> {
    return true;
  }

  async resolve(id: string): Promise<FileRef | null> {
    return refFromPath(id);
  }

  onExternalOpen(cb: (refs: FileRef[]) => void): () => void {
    void invoke<string[]>("startup_files").then((paths) => { if (paths.length) cb(paths.map((p) => refFromPath(p))); });
    const un = listen<string[]>("open-files", (ev) => cb(ev.payload.map((p) => refFromPath(p))));
    return () => { void un.then((f) => f()); };
  }

  /** Tauri delivers dropped files as a native event ("open-files"), not through DataTransfer. */
  async fromDataTransfer(): Promise<FileRef[]> {
    return [];
  }

  async child(dir: FileRef, name: string): Promise<FileRef | null> {
    const p = await invoke<string | null>("fs_child", { dir: dir.path ?? dir.id, name });
    return p ? refFromPath(p) : null;
  }
}

// ------------------------------------------------------------------------------------------ search

interface RustHit { path: string; line: number; column: number; length: number; preview: string }
interface RustPreview { path: string; count: number; before: string; after: string }

class TauriSearchProvider implements SearchProvider {
  private nextId = 1;
  private lastPreview: { key: string; files: Map<string, string> } | null = null;

  async search(root: FileRef, query: SearchQuery, onHit: (hit: SearchHit) => void, signal: AbortSignal): Promise<{ filesScanned: number }> {
    const id = this.nextId++;
    const channel = new Channel<RustHit[]>();
    channel.onmessage = (hits) => { for (const h of hits) onHit({ file: refFromPath(h.path), line: h.line, column: h.column, length: h.length, preview: h.preview }); };
    const onAbort = () => { void invoke("search_cancel", { id }); };
    signal.addEventListener("abort", onAbort);
    try {
      const filesScanned = await invoke<number>("search_run", { id, root: root.path ?? root.id, query, limit: 20000, onHits: channel });
      return { filesScanned };
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async replaceAll(root: FileRef, query: SearchQuery, replacement: string, dryRun: boolean, only?: string[]): Promise<ReplacePreview> {
    const key = JSON.stringify([root.id, query, replacement]);
    if (dryRun) {
      const files = await invoke<RustPreview[]>("replace_preview", { root: root.path ?? root.id, query, replacement });
      this.lastPreview = { key, files: new Map(files.map((f) => [f.path, f.after])) };
      return { files: files.map((f) => ({ file: refFromPath(f.path), count: f.count, before: f.before, after: f.after })), totalReplacements: files.reduce((n, f) => n + f.count, 0) };
    }
    if (!this.lastPreview || this.lastPreview.key !== key) throw new Error("Preview the replacement first.");
    const pairs = [...this.lastPreview.files].filter(([p]) => !only || only.includes(p));
    const r = await invoke<{ written: number; totalReplacements: number; errors: [string, string][] }>("replace_apply", { files: pairs, query, replacement });
    this.lastPreview = null;
    return { files: [], totalReplacements: r.totalReplacements, written: r.written, errors: r.errors.map(([p, message]) => ({ file: refFromPath(p), message })) };
  }
}

// ------------------------------------------------------------------------------------------ runner

type RunEvent = { type: "stdout" | "stderr"; data: string } | { type: "exit"; data: number };

class TauriRunner implements Runner {
  run(req: RunRequest): RunHandle {
    const out: ((s: string) => void)[] = [];
    const err: ((s: string) => void)[] = [];
    const exit: ((c: number) => void)[] = [];
    const channel = new Channel<RunEvent>();
    channel.onmessage = (ev) => {
      if (ev.type === "exit") exit.forEach((f) => f(ev.data));
      else if (ev.type === "stdout") out.forEach((f) => f(ev.data));
      else err.forEach((f) => f(ev.data));
    };
    const started = invoke<{ id: number; commandLine: string }>("run_start", { req, onEvent: channel });
    started.catch((e) => {
      // Spawn failures (no pwsh, cwd outside scope) surface as stderr + exit code -1.
      queueMicrotask(() => { err.forEach((f) => f(`${String(e)}\n`)); exit.forEach((f) => f(-1)); });
    });
    return {
      commandLine: started.then((s) => s.commandLine, () => ""),
      onStdout: (cb) => { out.push(cb); },
      onStderr: (cb) => { err.push(cb); },
      onExit: (cb) => { exit.push(cb); },
      kill: async () => { const s = await started.catch(() => null); if (s) await invoke("run_kill", { id: s.id }); },
    };
  }

  hasMarkOfTheWeb(file: string): Promise<boolean> {
    return invoke<boolean>("run_has_motw", { path: file });
  }

  async getParameters(text: string): Promise<ScriptParameter[]> {
    const r = await invoke<{ parameters: ScriptParameter[] }>("ps_request", { method: "ps.parameters", params: { text } });
    return r.parameters.map((p) => ({ ...p, defaultValue: p.defaultValue ?? undefined }));
  }
}

// ------------------------------------------------------------------------------------------ environment

class RegistryEnvStore implements EnvStore {
  list(scope: EnvScope): Promise<EnvVar[]> {
    return invoke<EnvVar[]>("env_list", { scope });
  }
  set(scope: EnvScope, v: EnvVar): Promise<void> {
    return this.apply(scope, { set: [v], remove: [] });
  }
  remove(scope: EnvScope, name: string): Promise<void> {
    return this.apply(scope, { set: [], remove: [name] });
  }
  async apply(scope: EnvScope, changes: { set: EnvVar[]; remove: string[] }): Promise<void> {
    await invoke("env_apply", { scope, changes });
  }
  listBackups(): Promise<EnvBackup[]> {
    return invoke<EnvBackup[]>("env_backups");
  }
  restoreBackup(id: string): Promise<void> {
    return invoke("env_restore", { id });
  }
  expand(value: string): Promise<string> {
    return invoke<string>("env_expand", { value });
  }
  pathExists(paths: string[]): Promise<boolean[]> {
    return invoke<boolean[]>("env_paths_exist", { paths });
  }
}

// ------------------------------------------------------------------------------------------ session, settings, SQL

class TauriSessionStore implements SessionStore {
  save(state: SessionState): Promise<void> {
    return invoke("session_save", { state });
  }
  async load(): Promise<SessionState | null> {
    return (await invoke<SessionState | null>("session_load")) ?? null;
  }
}

class SidecarSqlRunner implements SqlRunner {
  query(conn: SqlConnectionInfo, sql: string, opts: { readOnly: boolean }) {
    return invoke<{ resultSets: { columns: string[]; rows: (string | number | boolean | null)[][]; rowsAffected?: number }[]; messages: string[]; elapsedMs: number }>(
      "sidecar_request",
      { method: "sql.query", params: { server: conn.server, database: conn.database, sql, readOnly: opts.readOnly } },
    );
  }
  async listConnections(): Promise<SqlConnectionInfo[]> {
    return ((await invoke<SqlConnectionInfo[] | null>("store_load", { name: "sql-connections" })) ?? []);
  }
  async saveConnections(conns: SqlConnectionInfo[]): Promise<void> {
    await invoke("store_save", { name: "sql-connections", value: conns });
  }
}

// ------------------------------------------------------------------------------------------ linters

/**
 * Wraps a helper-backed linter with the browser linter as a fallback, so linting keeps working when the
 * sidecar or pwsh is unavailable. After a failure the helper is retried at most once a minute.
 */
function withFallback(id: string, languages: string[], fallback: WebLinter, primary: (text: string, uri: string) => Promise<Diagnostic[]>, format?: (text: string, uri: string) => Promise<string>): Linter {
  let failedAt = 0;
  return {
    id,
    languages,
    async lint(text, uri) {
      if (Date.now() - failedAt > 60_000) {
        try {
          return await primary(text, uri);
        } catch (e) {
          failedAt = Date.now();
          console.warn(`${id}: helper unavailable, using the built-in linter`, e);
        }
      }
      return fallback.lint(text, uri);
    },
    format: format ?? fallback.format?.bind(fallback),
  };
}

export function createDesktopLinters(opts: { jsonAllowComments: () => boolean; workspaceRoot: () => string | undefined }): Linter[] {
  const web = createWebLinters({ jsonAllowComments: opts.jsonAllowComments });
  const webTsql = web.find((l) => l.languages.includes("sql"))!;
  const webPs = web.find((l) => l.languages.includes("powershell"))!;
  const rest = web.filter((l) => l !== webTsql && l !== webPs);
  const psSettings = () => {
    const root = opts.workspaceRoot();
    return root ? `${root}${isWindows ? "\\" : "/"}PSScriptAnalyzerSettings.psd1` : undefined;
  };

  // T-SQL: ScriptDom in the .NET sidecar (full parser, same SP rule ids as the browser linter).
  const tsql = withFallback(
    "tsql",
    ["sql"],
    webTsql,
    async (text) => (await invoke<{ diagnostics: Diagnostic[] }>("sidecar_request", { method: "tsql.lint", params: { text } })).diagnostics,
    async (text) => (await invoke<{ text: string }>("sidecar_request", { method: "tsql.format", params: { text } })).text,
  );

  // PowerShell: AST parse errors always; PSScriptAnalyzer rules when the module is installed, else the
  // browser rule set (aliases, Write-Host, Invoke-Expression, credentials) on top of the AST errors.
  const ps = withFallback(
    "powershell",
    ["powershell"],
    webPs,
    async (text, uri) => {
      const r = await invoke<{ diagnostics: Diagnostic[]; analyzer: boolean }>("ps_request", { method: "ps.lint", params: { text, settingsPath: psSettings() } });
      if (r.analyzer) return r.diagnostics;
      const extra = (await webPs.lint(text, uri)).filter((d) => d.ruleId !== "PSParseError");
      return [...r.diagnostics, ...extra];
    },
    async (text) => (await invoke<{ text: string }>("ps_request", { method: "ps.format", params: { text, settingsPath: psSettings() } })).text,
  );

  return [tsql, ps, ...rest];
}

// ------------------------------------------------------------------------------------------ platform

export function createDesktopPlatform(hooks: { workspaceRoot: () => string | undefined }): Platform {
  let jsonComments = false;
  const fs = new TauriFileSystemProvider();
  return {
    name: "desktop",
    fs,
    session: new TauriSessionStore(),
    search: new TauriSearchProvider(),
    linters: createDesktopLinters({ jsonAllowComments: () => jsonComments, workspaceRoot: hooks.workspaceRoot }),
    runner: new TauriRunner(),
    env: new RegistryEnvStore(),
    sql: new SidecarSqlRunner(),
    settings: {
      load: async () => {
        const v = await invoke<{ jsonAllowComments?: boolean } | null>("store_load", { name: "settings" });
        jsonComments = !!v?.jsonAllowComments;
        return v;
      },
      save: async (v) => {
        jsonComments = !!(v as { jsonAllowComments?: boolean }).jsonAllowComments;
        await invoke("store_save", { name: "settings", value: v });
      },
    },
    setTitle: (title) => { void getCurrentWindow().setTitle(title); },
    resolveResource: async (base, relative) => {
      const p = await invoke<string | null>("resolve_resource", { base: base.path ?? base.id, relative }).catch(() => null);
      return p ? convertFileSrc(p) : null;
    },
  };
}
