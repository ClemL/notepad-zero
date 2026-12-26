import { createStore } from "zustand/vanilla";
import type { ShownTheme } from "../settings/display";
import type { Diagnostic, EncodingName, Eol, FileRef, RecentFile, RunRequest, SearchHit, SearchQuery, TabKind, ViewMode, ReplacePreview, SqlResultSet } from "../providers";
import { DEFAULT_SETTINGS, type Settings } from "../settings/settings";

export interface Tab {
  id: string;
  kind: TabKind;
  title: string;
  fileRef?: FileRef;
  language: string;
  /** User picked the language manually; do not re-detect on save-as. */
  languagePinned?: boolean;
  encoding: EncodingName;
  eol: Eol;
  dirty: boolean;
  untitledIndex?: number;
  viewMode: ViewMode;
  readOnly?: boolean;
  diff?: { left: string; right: string };
  /** File changed on disk while open (desktop watcher). */
  externalChange?: boolean;
  /** Restored from session but the host needs a permission prompt before reading (web FSA). */
  needsPermission?: boolean;
  /** Settings document: saving applies settings. */
  isSettings?: boolean;
  sizeBytes?: number;
  /** Tail mode: following appended data on disk (read-only while on). */
  tail?: boolean;
}

export interface OutputLine { stream: "stdout" | "stderr" | "info"; text: string; }

/** A finished run kept in memory for this session (spec §4.4 run history). Never written to disk. */
export interface RunRecord {
  id: string;
  title: string;
  request: RunRequest;
  commandLine?: string;
  startedAt: number;
  durationMs?: number;
  exitCode?: number | null;
  stopped?: boolean;
  lines: OutputLine[];
}

export interface RunState {
  running: boolean;
  title?: string;
  commandLine?: string;
  startedAt?: number;
  exitCode?: number | null;
  durationMs?: number;
  lines: OutputLine[];
  /** Newest first. */
  history: RunRecord[];
  /** History record shown in the Output panel; undefined = the current/last run. */
  viewing?: string;
}

export interface SearchState {
  query: SearchQuery;
  replacement: string;
  root: FileRef | null;
  scope: "folder" | "openTabs";
  running: boolean;
  hits: SearchHit[];
  filesScanned: number;
  error?: string;
  filter: string;
  collapsed: Record<string, boolean>;
  preview?: ReplacePreview;
  limitReached?: boolean;
}

export interface SqlState {
  running: boolean;
  resultSets: SqlResultSet[];
  messages: string[];
  elapsedMs?: number;
  error?: string;
  connection?: string;
  readOnly: boolean;
}

export type DialogButton = { id: string; label: string; primary?: boolean };
export interface DialogRequest {
  id: string;
  title: string;
  message: string;
  detail?: string;
  buttons: DialogButton[];
  /** Optional form fields (parameters prompt). */
  fields?: { name: string; label: string; value: string; type: "text" | "checkbox"; required?: boolean }[];
  resolve: (r: { button: string; values: Record<string, string> }) => void;
}

export interface QuickPickItem { id: string; label: string; detail?: string; keys?: string; group?: string; }
export interface QuickPickRequest {
  placeholder: string;
  /** The dialog's name for a screen reader. */
  name: string;
  items: QuickPickItem[];
  resolve: (id: string | null) => void;
}

export interface Toast { id: number; text: string; kind: "info" | "error" | "success"; }

export type PanelId = "problems" | "search" | "output" | "sql" | "replaceTabs";

export interface AppState {
  tabs: Tab[];
  activeId: string | null;
  untitledCounter: number;
  recent: RecentFile[];
  split: { enabled: boolean; rightId: string | null };
  panel: { open: boolean; active: PanelId; height: number };
  sidebar: { open: boolean; view: "folder" | "outline" };
  diagnostics: Record<string, Diagnostic[]>;
  settings: Settings;
  /** The theme on screen: settings.theme, with System resolved by the device. */
  shownTheme: ShownTheme;
  search: SearchState;
  run: RunState;
  sql: SqlState;
  folderRoot: FileRef | null;
  findInFilesOpen: boolean;
  dialogs: DialogRequest[];
  quickPick: QuickPickRequest | null;
  /** Help › Keyboard Shortcuts (F1) is open. */
  shortcutsOpen: boolean;
  /** The Display settings dialog (the menu bar's gear) is open. */
  displayOpen: boolean;
  /** The sheet of open files (Switch File…, and Folded's file name) is open. */
  filesOpen: boolean;
  /** The window is as narrow as a folded phone. */
  smallScreen: boolean;
  toasts: Toast[];
  macro: { recording: boolean; hasMacro: boolean };
  cursor: { line: number; column: number; selection: number };
  ready: boolean;
}

export const initialState = (): AppState => ({
  tabs: [],
  activeId: null,
  untitledCounter: 0,
  recent: [],
  split: { enabled: false, rightId: null },
  panel: { open: false, active: "problems", height: 220 },
  sidebar: { open: false, view: "folder" },
  diagnostics: {},
  settings: DEFAULT_SETTINGS,
  shownTheme: "dark",
  search: {
    query: { pattern: "", isRegex: false, matchCase: false, wholeWord: false, include: "", exclude: "" },
    replacement: "",
    root: null,
    scope: "folder",
    running: false,
    hits: [],
    filesScanned: 0,
    filter: "",
    collapsed: {},
  },
  run: { running: false, lines: [], history: [] },
  sql: { running: false, resultSets: [], messages: [], readOnly: true },
  folderRoot: null,
  findInFilesOpen: false,
  dialogs: [],
  quickPick: null,
  shortcutsOpen: false,
  displayOpen: false,
  filesOpen: false,
  smallScreen: false,
  toasts: [],
  macro: { recording: false, hasMacro: false },
  cursor: { line: 1, column: 1, selection: 0 },
  ready: false,
});

export type AppStore = ReturnType<typeof createAppStore>;

export function createAppStore() {
  return createStore<AppState>()(() => initialState());
}

export function updateTab(store: AppStore, id: string, patch: Partial<Tab>): void {
  store.setState((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...patch } : t)) }));
}
