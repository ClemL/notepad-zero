/**
 * Provider interfaces: the seam between the shared UI and each host (web, desktop).
 * The UI never calls a platform API directly; it only talks to these interfaces.
 *
 * Deviation from spec §3: FileSystemProvider deals in bytes (readBytes/writeBytes).
 * Encoding and EOL detection/conversion live once, in core (`text/encoding.ts`),
 * instead of being re-implemented by every host. `readTextFile`/`writeTextFile`
 * in `text/fileText.ts` provide the spec's read()/write() shape on top.
 */

export interface FileRef {
  /** Stable id. Web: random id keyed to a persisted FileSystemHandle. Desktop: absolute path. */
  id: string;
  name: string;
  /** Absolute path when the host knows it (desktop). */
  path?: string;
  kind?: "file" | "directory";
}

export type Eol = "CRLF" | "LF";
export type EncodingName = "utf-8" | "utf-8-bom" | "utf-16le" | "utf-16be" | "windows-1252";

export interface TextFileInfo {
  text: string;
  encoding: EncodingName;
  eol: Eol;
  bom: boolean;
  /** Byte size on disk. */
  size: number;
}

export interface FileSystemProvider {
  readonly canPickFolders: boolean;
  readonly canWatch: boolean;
  /** True when files can be written back in place (FSA API or native). False: save = download. */
  readonly canWriteInPlace: boolean;
  /** False when refs cannot be re-opened after a reload (no FSA): the session then stores every tab's content. */
  readonly canRestoreRefs: boolean;
  open(opts?: { multiple?: boolean }): Promise<FileRef[]>;
  readBytes(ref: FileRef): Promise<Uint8Array>;
  writeBytes(ref: FileRef, bytes: Uint8Array): Promise<void>;
  /** Prompts for a location and writes. Returns null if the user cancelled. */
  saveAs(bytes: Uint8Array, suggestedName: string): Promise<FileRef | null>;
  pickFolder?(): Promise<FileRef | null>;
  listFolder?(ref: FileRef, opts?: { recursive?: boolean; signal?: AbortSignal }): AsyncIterable<FileRef>;
  watch?(ref: FileRef, onChange: () => void): () => void;
  /** Re-acquire permission for a persisted ref (web: FSA re-permission prompt after reload). */
  ensurePermission?(ref: FileRef, mode: "read" | "readwrite"): Promise<boolean>;
  /** Restore a ref by id (web: from IndexedDB; desktop: path). */
  resolve?(id: string): Promise<FileRef | null>;
  /** Files handed to the app by the OS ("Open with", PWA file_handlers, single-instance args). */
  onExternalOpen?(cb: (refs: FileRef[]) => void): () => void;
  /** Files dropped on the window. */
  fromDataTransfer?(dt: DataTransfer): Promise<FileRef[]>;
  /**
   * Reads from `offset` to the current end of the file, plus the current size (tail mode). A size smaller than
   * `offset` means the file was truncated or replaced. With `headLength`, also returns the file's first bytes (up to
   * that many) so a file that was cleared and refilled past the old size can be told apart from one that grew.
   */
  readFrom?(ref: FileRef, offset: number, headLength?: number): Promise<{ bytes: Uint8Array; size: number; head?: Uint8Array }>;
  /** Finds a direct child by name (used to read scratchpad.lint.json from a workspace root). */
  child?(dir: FileRef, name: string): Promise<FileRef | null>;
}

export interface SearchQuery {
  pattern: string;
  isRegex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  /** Glob-ish include filter, e.g. "*.sql;*.ps1". Empty = all text files. */
  include?: string;
  exclude?: string;
}

export interface SearchHit {
  file: FileRef;
  line: number; // 1-based
  column: number; // 1-based
  length: number;
  preview: string;
}

export interface ReplaceFilePreview {
  file: FileRef;
  count: number;
  before: string;
  after: string;
}

export interface ReplacePreview {
  files: ReplaceFilePreview[];
  totalReplacements: number;
  /** Set when dryRun=false and files were written. */
  written?: number;
  errors?: { file: FileRef; message: string }[];
}

export interface SearchProvider {
  search(root: FileRef, query: SearchQuery, onHit: (hit: SearchHit) => void, signal: AbortSignal): Promise<{ filesScanned: number }>;
  /** dryRun=true: compute previews only. dryRun=false: write the previously previewed files. */
  replaceAll(root: FileRef, query: SearchQuery, replacement: string, dryRun: boolean, only?: string[]): Promise<ReplacePreview>;
}

export type Severity = "error" | "warning" | "info" | "hint";

export interface Diagnostic {
  line: number; // 1-based
  col: number; // 1-based
  endLine: number;
  endCol: number;
  severity: Severity;
  ruleId: string;
  message: string;
  source?: string;
}

export interface Linter {
  readonly id: string;
  readonly languages: string[];
  lint(text: string, uri: string): Promise<Diagnostic[]>;
  format?(text: string, uri: string): Promise<string>;
}

export type Shell = "pwsh" | "powershell";

export interface RunRequest {
  file?: string;
  text?: string;
  shell?: Shell;
  args?: string[];
  cwd?: string;
  loadProfile?: boolean;
  executionPolicyBypass?: boolean;
}

export interface RunHandle {
  /** The exact command line, shown in the output header (spec §6.3). */
  readonly commandLine: Promise<string>;
  onStdout(cb: (chunk: string) => void): void;
  onStderr(cb: (chunk: string) => void): void;
  onExit(cb: (code: number) => void): void;
  kill(): Promise<void>;
}

export interface ScriptParameter {
  name: string;
  type: string;
  mandatory: boolean;
  defaultValue?: string;
  isSwitch: boolean;
}

export interface Runner {
  run(req: RunRequest): RunHandle;
  /** Returns true when the file carries a Mark-of-the-Web Zone.Identifier stream. */
  hasMarkOfTheWeb?(file: string): Promise<boolean>;
  /** Parses the script's param() block (PowerShell AST). */
  getParameters?(text: string): Promise<ScriptParameter[]>;
}

export type EnvScope = "User" | "Machine";

export interface EnvVar {
  name: string;
  value: string;
  kind: "REG_SZ" | "REG_EXPAND_SZ";
}

export interface EnvBackup {
  id: string;
  createdAt: string;
  path?: string;
}

export interface EnvStore {
  list(scope: EnvScope): Promise<EnvVar[]>;
  set(scope: EnvScope, v: EnvVar): Promise<void>;
  remove(scope: EnvScope, name: string): Promise<void>;
  /** Writes several changes as one operation (one backup, one elevation prompt, one broadcast). */
  apply?(scope: EnvScope, changes: { set: EnvVar[]; remove: string[] }): Promise<void>;
  listBackups?(): Promise<EnvBackup[]>;
  restoreBackup?(id: string): Promise<void>;
  /** Expands %VAR% references using the current process environment. */
  expand?(value: string): Promise<string>;
  pathExists?(paths: string[]): Promise<boolean[]>;
}

export interface SessionTab {
  id: string;
  title: string;
  fileRef?: FileRef;
  language: string;
  encoding: EncodingName;
  eol: Eol;
  /** Present when the buffer has unsaved changes or the tab is untitled. */
  content?: string;
  dirty: boolean;
  untitledIndex?: number;
  viewMode?: ViewMode;
  cursor?: { line: number; column: number };
  scrollTop?: number;
  kind?: TabKind;
  /** For diff tabs: the two tab ids being compared. */
  diff?: { left: string; right: string };
  /** Tail mode was on: resume following the file after restore. */
  tail?: boolean;
}

export type TabKind = "text" | "diff" | "env" | "settings" | "large";
export type ViewMode = "edit" | "preview" | "split";

export interface RecentFile {
  ref: FileRef;
  openedAt: number;
}

export interface SessionState {
  version: 1;
  tabs: SessionTab[];
  activeTabId: string | null;
  untitledCounter: number;
  recent: RecentFile[];
  savedAt: number;
}

export interface SessionStore {
  save(state: SessionState): Promise<void>;
  load(): Promise<SessionState | null>;
}

/** T-SQL execution against Azure SQL (desktop sidecar, spec §5.1). */
export interface SqlConnectionInfo {
  name: string;
  server: string;
  database: string;
}

export interface SqlResultSet {
  columns: string[];
  rows: (string | number | boolean | null)[][];
  rowsAffected?: number;
}

export interface SqlRunner {
  query(conn: SqlConnectionInfo, sql: string, opts: { readOnly: boolean }): Promise<{ resultSets: SqlResultSet[]; messages: string[]; elapsedMs: number }>;
  listConnections(): Promise<SqlConnectionInfo[]>;
  saveConnections(conns: SqlConnectionInfo[]): Promise<void>;
}

/** Everything a host hands to the shared UI. Optional members are capabilities. */
export interface Platform {
  readonly name: "web" | "desktop";
  fs: FileSystemProvider;
  session: SessionStore;
  search?: SearchProvider;
  linters: Linter[];
  runner?: Runner;
  env?: EnvStore;
  sql?: SqlRunner;
  /** Settings persistence (key/value JSON). */
  settings: { load(): Promise<unknown | null>; save(value: unknown): Promise<void> };
  /** Desktop: set window title etc. */
  setTitle?(title: string): void;
  /** Resolve a relative resource (e.g. Markdown image) against a file. */
  resolveResource?(base: FileRef, relative: string): Promise<string | null>;
}

/** Thrown by hosts when a persisted file needs a user gesture to re-grant access (web FSA). */
export class PermissionRequiredError extends Error {
  constructor(public readonly ref: FileRef) {
    super(`Access to ${ref.name} must be granted again.`);
    this.name = "PermissionRequiredError";
  }
}

/** Thrown when a file no longer exists. */
export class FileNotFoundError extends Error {
  constructor(public readonly ref: FileRef) {
    super(`${ref.path ?? ref.name} no longer exists.`);
    this.name = "FileNotFoundError";
  }
}
