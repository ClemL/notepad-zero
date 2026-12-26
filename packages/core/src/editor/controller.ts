import type * as Monaco from "monaco-editor";
import {
  FileNotFoundError,
  PermissionRequiredError,
  type EncodingName,
  type Eol,
  type FileRef,
  type Platform,
  type RunHandle,
  type RunRequest,
  type SearchHit,
  type SessionState,
  type SessionTab,
  type ViewMode,
} from "../providers";
import { createAppStore, updateTab, type AppState, type DialogButton, type DialogRequest, type PanelId, type QuickPickItem, type RunRecord, type Tab } from "../session/store";
import { CommandRegistry } from "../commands/registry";
import { mergeSettings, type Settings } from "../settings/settings";
import { applyDisplay, isDark, onSchemeChange, type ShownTheme } from "../settings/display";
import { createStreamDecoder, decodeFile, encodeFile, ENCODING_LABELS, ALL_ENCODINGS, UnencodableCharacterError } from "../text/encoding";
import { LineBreakNormalizer } from "../text/tail";
import type { LineOp } from "../grid/csvEdit";
import { detectLanguage, hasPreview, LANGUAGE_LABELS } from "../text/language";
import { LintService } from "../lint/service";
import { findMatches, replaceAllInText, InvalidPatternError } from "../search/replaceEngine";
import { TABLE_SNIPPET, toggleTaskLine } from "../text/markdownOps";
import { opensInBoth, shownLayout, shownViewMode } from "../settings/layout";
import { MacroRecorder } from "./macro";
import { BookmarkManager } from "./bookmarks";

let idCounter = 0;
export function newId(prefix = "t"): string {
  const rnd = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}${Date.now().toString(36)}${(idCounter++).toString(36)}${rnd}`;
}

export interface TextTabInit {
  title: string;
  text: string;
  fileRef?: FileRef;
  language?: string;
  encoding?: EncodingName;
  eol?: Eol;
  dirty?: boolean;
  untitledIndex?: number;
  viewMode?: ViewMode;
  readOnly?: boolean;
  id?: string;
  activate?: boolean;
  isSettings?: boolean;
  sizeBytes?: number;
  needsPermission?: boolean;
}

const SETTINGS_TITLE = "settings.json";

/** Per-tab state while tail mode follows a file. */
interface TailState {
  offset: number;
  decode: (bytes: Uint8Array) => string;
  eol: LineBreakNormalizer;
  timer: ReturnType<typeof setInterval>;
  busy: boolean;
  again: boolean;
  /** readOnly before tail mode was turned on. */
  wasReadOnly: boolean;
  /** First bytes of the file as followed (up to TAIL_HEAD_BYTES): a different start means it was replaced. */
  head: Uint8Array;
}

/** Bytes compared at the start of a followed file. Enough to get past fixed log headers (IIS, W3C) into a timestamp. */
const TAIL_HEAD_BYTES = 1024;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * The application controller: owns Monaco models, tab lifecycle, session persistence,
 * file I/O through the platform providers, and the command registry.
 */
export class EditorController {
  readonly store = createAppStore();
  readonly commands = new CommandRegistry();
  readonly models = new Map<string, Monaco.editor.ITextModel>();
  readonly largeTexts = new Map<string, string>();
  readonly lint: LintService;
  readonly macro: MacroRecorder;
  readonly bookmarks: BookmarkManager;
  /** Editor instances keyed by pane ("left" | "right"). */
  readonly editors = new Map<string, Monaco.editor.IStandaloneCodeEditor>();
  activePane: "left" | "right" = "left";

  private readonly savedVersions = new Map<string, number>();
  private readonly metaDirty = new Set<string>();
  private readonly viewStates = new Map<string, Monaco.editor.ICodeEditorViewState | null>();
  private readonly watchers = new Map<string, () => void>();
  private readonly lastWrite = new Map<string, number>();
  private readonly disposers: (() => void)[] = [];
  private sessionDirty = false;
  private sessionTimer?: ReturnType<typeof setInterval>;
  private runHandle?: RunHandle;
  /** Whether the last Output line is still open (no line break seen yet), and from which stream. */
  private runStopRequested = false;
  private outputOpen: "stdout" | "stderr" | "info" | null = null;
  private readonly tails = new Map<string, TailState>();
  /** Set while tail mode writes to a model, so the change is not counted as an edit. */
  private tailWriting = false;
  private searchAbort?: AbortController;
  private toastSeq = 0;

  constructor(public readonly platform: Platform, public readonly monaco: typeof Monaco) {
    this.lint = new LintService(this);
    this.macro = new MacroRecorder(this);
    this.bookmarks = new BookmarkManager(this);
    this.commands.onError = (cmd, err) => this.toast(`${cmd.title}: ${errorMessage(err)}`, "error");
  }

  // ---------------------------------------------------------------- state helpers
  get state(): AppState { return this.store.getState(); }
  get settings(): Settings { return this.state.settings; }
  getTab(id: string | null | undefined): Tab | undefined { return id ? this.state.tabs.find((t) => t.id === id) : undefined; }
  get activeTab(): Tab | undefined { return this.getTab(this.state.activeId); }
  get activeEditor(): Monaco.editor.IStandaloneCodeEditor | undefined {
    return this.editors.get(this.activePane) ?? this.editors.get("left");
  }
  /** The tab shown in the focused pane (right pane in split mode may differ from activeId). */
  get focusedTabId(): string | null {
    if (this.activePane === "right" && this.state.split.enabled) return this.state.split.rightId ?? this.state.activeId;
    return this.state.activeId;
  }
  get focusedModel(): Monaco.editor.ITextModel | undefined {
    const id = this.focusedTabId;
    return id ? this.models.get(id) : undefined;
  }

  toast(text: string, kind: "info" | "error" | "success" = "info"): void {
    const id = ++this.toastSeq;
    this.store.setState((s) => ({ toasts: [...s.toasts, { id, text, kind }] }));
    setTimeout(() => this.store.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === "error" ? 8000 : 4000);
  }

  dialog(req: Omit<DialogRequest, "id" | "resolve">): Promise<{ button: string; values: Record<string, string> }> {
    return new Promise((resolve) => {
      const id = newId("d");
      const done = (r: { button: string; values: Record<string, string> }) => {
        this.store.setState((s) => ({ dialogs: s.dialogs.filter((d) => d.id !== id) }));
        resolve(r);
      };
      this.store.setState((s) => ({ dialogs: [...s.dialogs, { ...req, id, resolve: done }] }));
    });
  }

  async confirm(title: string, message: string, buttons: DialogButton[] = [{ id: "ok", label: "OK", primary: true }, { id: "cancel", label: "Cancel" }]): Promise<string> {
    return (await this.dialog({ title, message, buttons })).button;
  }

  quickPick(placeholder: string, items: QuickPickItem[], name = placeholder): Promise<string | null> {
    // Where the keyboard was, so a command acts there and Esc returns to it.
    const before = typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null);
    return new Promise((resolve) => {
      this.store.setState({
        quickPick: {
          placeholder,
          name,
          items,
          resolve: (id) => { this.store.setState({ quickPick: null }); if (before?.isConnected && before !== document.body) before.focus(); resolve(id); },
        },
      });
    });
  }

  showPanel(id: PanelId, toggle = false): void {
    const p = this.state.panel;
    this.store.setState({ panel: { ...p, open: toggle && p.open && p.active === id ? false : true, active: id } });
  }

  // ---------------------------------------------------------------- lifecycle
  async init(): Promise<void> {
    const rawSettings = await this.platform.settings.load().catch(() => null);
    this.applySettings(mergeSettings(rawSettings ?? {}), false);
    await this.restoreSession();
    if (this.state.tabs.length === 0) this.newUntitled();
    this.store.setState({ ready: true });

    this.disposers.push(this.store.subscribe((s, prev) => {
      if (s.tabs !== prev.tabs || s.activeId !== prev.activeId || s.recent !== prev.recent) this.sessionDirty = true;
      if (s.activeId !== prev.activeId || s.tabs !== prev.tabs) this.updateTitle();
    }));
    this.restartSessionTimer();
    if (typeof window !== "undefined") {
      const flush = () => { void this.saveSession(); };
      const onVis = () => { if (document.visibilityState === "hidden") flush(); };
      window.addEventListener("blur", flush);
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", onVis);
      this.disposers.push(() => { window.removeEventListener("blur", flush); window.removeEventListener("pagehide", flush); document.removeEventListener("visibilitychange", onVis); });
    }
    const off = this.platform.fs.onExternalOpen?.((refs) => { void this.openRefs(refs); });
    if (off) this.disposers.push(off);
    this.updateTitle();
  }

  dispose(): void {
    for (const d of this.disposers) d();
    this.stopFollowingScheme?.();
    if (this.sessionTimer) clearInterval(this.sessionTimer);
    for (const w of this.watchers.values()) w();
    for (const id of [...this.tails.keys()]) this.stopTail(id, true);
  }

  private restartSessionTimer(): void {
    if (this.sessionTimer) clearInterval(this.sessionTimer);
    this.sessionTimer = setInterval(() => { if (this.sessionDirty) void this.saveSession(); }, Math.max(1, this.settings.sessionSaveIntervalSec) * 1000);
  }

  private updateTitle(): void {
    const t = this.activeTab;
    const title = t ? `${t.dirty ? "*" : ""}${t.fileRef?.path ?? t.title} - Scratchpad` : "Scratchpad";
    if (this.platform.setTitle) this.platform.setTitle(title);
    else if (typeof document !== "undefined") document.title = title;
  }

  applySettings(next: Settings, persist = true): void {
    const prev = this.state.settings;
    this.store.setState({ settings: next });
    this.commands.applyKeybindings(next.keybindings);
    this.applyTheme(next);
    if (prev.sessionSaveIntervalSec !== next.sessionSaveIntervalSec) this.restartSessionTimer();
    if (prev.tail.intervalMs !== next.tail.intervalMs) for (const [id, st] of this.tails) { clearInterval(st.timer); st.timer = this.tailTimer(id); }
    if (JSON.stringify(prev.lint) !== JSON.stringify(next.lint) || prev.jsonAllowComments !== next.jsonAllowComments) this.lint.relintAll();
    if (prev.layout !== next.layout || prev.markdownLayout !== next.markdownLayout) {
      // Files already open follow the new choice, unless they show their rendering alone.
      for (const t of this.state.tabs) {
        if (t.kind === "text" && !t.isSettings && t.viewMode === "edit" && opensInBoth(t.language, next) && !opensInBoth(t.language, prev)) updateTab(this.store, t.id, { viewMode: "split" });
      }
    }
    if (persist) void this.platform.settings.save(next);
  }

  private stopFollowingScheme: (() => void) | null = null;

  /** Shows the theme, header, density, text size and button size, and follows the device while the theme is System. */
  private applyTheme(next: Settings): void {
    const shown = applyDisplay({ theme: next.theme, header: next.header, density: next.density, textSize: next.textSize, buttonSize: next.buttonSize });
    this.defineMonacoTheme(shown);
    this.store.setState({ shownTheme: shown });
    this.stopFollowingScheme?.();
    this.stopFollowingScheme = next.theme === "system" ? onSchemeChange(() => this.applyTheme(this.settings)) : null;
  }

  /** Monaco cannot read CSS, so its theme takes the page's colours (palette.css, through styles.css) once set. */
  private defineMonacoTheme(shown: ShownTheme): void {
    if (typeof document === "undefined") return;
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    const base = shown === "contrast" ? "hc-light" : isDark(shown) ? "vs-dark" : "vs";
    const colors: Record<string, string> = {};
    // Monaco takes #rrggbb only: palette.css writes #fff and #000 short.
    const set = (key: string, value: string) => {
      const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
      const hex = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : value;
      if (/^#[0-9a-f]{6}$/i.test(hex)) colors[key] = hex;
    };
    set("editor.background", v("--bg"));
    set("editor.foreground", v("--fg"));
    set("editorLineNumber.foreground", v("--muted"));
    set("editorLineNumber.activeForeground", v("--fg"));
    set("editor.selectionBackground", v("--sel"));
    set("editor.lineHighlightBackground", v("--bg2"));
    set("editorCursor.foreground", v("--accent2"));
    set("editorGutter.background", v("--bg"));
    set("minimap.background", v("--bg"));
    set("editorWidget.background", v("--bg2"));
    set("editorWidget.border", v("--border"));
    set("focusBorder", v("--accent"));
    const name = `scratchpad-${shown}`;
    try {
      this.monaco.editor.defineTheme(name, { base, inherit: true, rules: [], colors });
      this.monaco.editor.setTheme(name);
    } catch {
      // A colour Monaco refuses must not stop the app from starting: its own theme is close enough.
      this.monaco.editor.setTheme(base);
    }
  }

  updateSettings(patch: Partial<Settings>): void {
    this.applySettings({ ...this.settings, ...patch });
  }

  // ---------------------------------------------------------------- session
  snapshot(): SessionState {
    const s = this.state;
    const tabs: SessionTab[] = [];
    for (const t of s.tabs) {
      if (t.isSettings) continue;
      const model = this.models.get(t.id);
      const editor = this.editorShowing(t.id);
      const vs = editor ? editor.saveViewState() : this.viewStates.get(t.id);
      const pos = vs?.cursorState?.[0]?.position;
      tabs.push({
        id: t.id,
        title: t.title,
        fileRef: t.fileRef,
        language: t.language,
        encoding: t.encoding,
        eol: t.eol,
        dirty: t.dirty,
        untitledIndex: t.untitledIndex,
        viewMode: t.viewMode,
        kind: t.kind,
        diff: t.diff,
        tail: this.tails.has(t.id) || undefined,
        content: model && (t.dirty || !t.fileRef || !this.platform.fs.canRestoreRefs) ? model.getValue(this.monaco.editor.EndOfLinePreference.LF) : undefined,
        cursor: pos ? { line: pos.lineNumber, column: pos.column } : undefined,
        scrollTop: vs?.viewState?.scrollTop,
      });
    }
    return { version: 1, tabs, activeTabId: s.activeId, untitledCounter: s.untitledCounter, recent: s.recent, savedAt: Date.now() };
  }

  async saveSession(): Promise<void> {
    if (!this.state.ready) return;
    this.sessionDirty = false;
    try { await this.platform.session.save(this.snapshot()); }
    catch (e) { this.sessionDirty = true; console.warn("Session save failed", e); }
  }

  private async restoreSession(): Promise<void> {
    const saved = await this.platform.session.load().catch(() => null);
    if (!saved || saved.version !== 1) return;
    this.store.setState({ untitledCounter: saved.untitledCounter ?? 0, recent: saved.recent ?? [] });
    const diffTabs: SessionTab[] = [];
    const tailIds: string[] = [];
    for (const st of saved.tabs) {
      if (st.kind === "diff") { diffTabs.push(st); continue; }
      if (st.kind === "env") { if (this.platform.env) this.openEnvironment(false); continue; }
      try {
        if (st.content !== undefined) {
          this.createTextTab({
            id: st.id, title: st.title, text: st.content, fileRef: st.fileRef, language: st.language, encoding: st.encoding, eol: st.eol,
            dirty: st.dirty, untitledIndex: st.untitledIndex, viewMode: st.viewMode, activate: false,
          });
        } else if (st.fileRef) {
          await this.openRef(st.fileRef, { activate: false, id: st.id, viewMode: st.viewMode, language: st.language, quietMissing: true, fromSession: true });
        }
        if (st.cursor || st.scrollTop) this.viewStates.set(st.id, fakeViewState(st));
        if (st.tail) tailIds.push(st.id);
      } catch (e) {
        console.warn("Could not restore tab", st.title, e);
      }
    }
    for (const st of diffTabs) {
      if (st.diff && this.models.has(st.diff.left) && this.models.has(st.diff.right)) this.addTab({ id: st.id, kind: "diff", title: st.title, language: "plaintext", encoding: "utf-8", eol: "CRLF", dirty: false, viewMode: "edit", diff: st.diff });
    }
    const active = saved.activeTabId && this.getTab(saved.activeTabId) ? saved.activeTabId : this.state.tabs[0]?.id ?? null;
    this.store.setState({ activeId: active });
    for (const id of tailIds) if (this.canTail(id)) await this.startTail(id).catch((e) => console.warn("Could not resume tail mode", e));
  }

  // ---------------------------------------------------------------- tabs
  private addTab(tab: Tab, activate = true): void {
    this.store.setState((s) => ({ tabs: [...s.tabs, tab], activeId: activate ? tab.id : s.activeId ?? tab.id }));
  }

  createTextTab(init: TextTabInit): string {
    const id = init.id ?? newId();
    const language = init.language ?? detectLanguage(init.title, init.text);
    const uri = this.monaco.Uri.from({ scheme: "scratchpad", path: `/${id}/${init.fileRef?.name ?? init.title}` });
    const model = this.monaco.editor.createModel(init.text, language, uri);
    model.updateOptions({ tabSize: this.settings.tabSize, insertSpaces: this.settings.insertSpaces });
    this.models.set(id, model);
    this.savedVersions.set(id, init.dirty ? -1 : model.getAlternativeVersionId());
    model.onDidChangeContent(() => this.onModelChanged(id));
    const tab: Tab = {
      id,
      kind: "text",
      title: init.title,
      fileRef: init.fileRef,
      language,
      encoding: init.encoding ?? this.settings.defaultEncoding,
      eol: init.eol ?? this.settings.defaultEol,
      dirty: !!init.dirty,
      untitledIndex: init.untitledIndex,
      viewMode: init.viewMode ?? (!init.isSettings && opensInBoth(language, this.settings) ? "split" : "edit"),
      readOnly: init.readOnly,
      isSettings: init.isSettings,
      sizeBytes: init.sizeBytes,
      needsPermission: init.needsPermission,
    };
    this.addTab(tab, init.activate !== false);
    if (!init.needsPermission) this.lint.schedule(id, 50);
    if (init.fileRef) this.startWatching(id, init.fileRef);
    return id;
  }

  private onModelChanged(id: string): void {
    const model = this.models.get(id);
    if (!model) return;
    if (this.tailWriting) {
      // Data appended from disk is the file's content, not an edit.
      this.savedVersions.set(id, model.getAlternativeVersionId());
      this.lint.schedule(id);
      return;
    }
    const dirty = model.getAlternativeVersionId() !== this.savedVersions.get(id) || this.metaDirty.has(id);
    const tab = this.getTab(id);
    if (tab && tab.dirty !== dirty) updateTab(this.store, id, { dirty });
    this.sessionDirty = true;
    this.lint.schedule(id);
  }

  private markMetaDirty(id: string): void {
    this.metaDirty.add(id);
    updateTab(this.store, id, { dirty: true });
  }

  private markSaved(id: string): void {
    const model = this.models.get(id);
    this.metaDirty.delete(id);
    if (model) this.savedVersions.set(id, model.getAlternativeVersionId());
    updateTab(this.store, id, { dirty: false, externalChange: false });
  }

  newUntitled(text = "", language?: string): string {
    const n = this.state.untitledCounter + 1;
    this.store.setState({ untitledCounter: n });
    return this.createTextTab({ title: `new ${n}`, text, untitledIndex: n, language: language ?? "plaintext" });
  }

  activate(id: string): void {
    if (this.getTab(id)) this.store.setState({ activeId: id });
  }

  /** Remember the outgoing tab's view state (cursor, scroll, folding) when a pane switches models. */
  rememberViewState(tabId: string, vs: Monaco.editor.ICodeEditorViewState | null): void { this.viewStates.set(tabId, vs); }
  recallViewState(tabId: string): Monaco.editor.ICodeEditorViewState | null | undefined { return this.viewStates.get(tabId); }

  private editorShowing(tabId: string): Monaco.editor.IStandaloneCodeEditor | undefined {
    for (const e of this.editors.values()) if (e.getModel() && e.getModel() === this.models.get(tabId)) return e;
    return undefined;
  }

  cycleTab(delta: number): void {
    const { tabs, activeId } = this.state;
    if (tabs.length < 2) return;
    const i = tabs.findIndex((t) => t.id === activeId);
    this.activate(tabs[(i + delta + tabs.length) % tabs.length].id);
  }

  moveTab(id: string, toIndex: number): void {
    this.store.setState((s) => {
      const tabs = [...s.tabs];
      const from = tabs.findIndex((t) => t.id === id);
      if (from < 0) return {};
      const [t] = tabs.splice(from, 1);
      tabs.splice(Math.max(0, Math.min(tabs.length, toIndex)), 0, t);
      return { tabs };
    });
  }

  async closeTab(id: string | null = this.state.activeId, opts: { force?: boolean } = {}): Promise<boolean> {
    const tab = this.getTab(id);
    if (!tab || !id) return false;
    if (tab.dirty && !opts.force) {
      const r = await this.confirm("Save changes?", `Save changes to ${tab.fileRef?.name ?? tab.title}?`, [
        { id: "save", label: "Save", primary: true },
        { id: "discard", label: "Don't Save" },
        { id: "cancel", label: "Cancel" },
      ]);
      if (r === "cancel") return false;
      if (r === "save" && !(await this.save(id))) return false;
    }
    // Diff tabs that reference this tab go too.
    for (const t of this.state.tabs) if (t.kind === "diff" && t.diff && (t.diff.left === id || t.diff.right === id)) await this.closeTab(t.id, { force: true });
    const { tabs, activeId } = this.state;
    const idx = tabs.findIndex((t) => t.id === id);
    const remaining = tabs.filter((t) => t.id !== id);
    const nextActive = activeId === id ? (remaining[Math.min(idx, remaining.length - 1)]?.id ?? null) : activeId;
    this.store.setState((s) => ({
      tabs: remaining,
      activeId: nextActive,
      split: s.split.rightId === id ? { ...s.split, rightId: null } : s.split,
    }));
    this.lint.clear(id);
    this.stopTail(id, true);
    this.watchers.get(id)?.();
    this.watchers.delete(id);
    this.bookmarks.forget(id);
    const model = this.models.get(id);
    this.models.delete(id);
    this.largeTexts.delete(id);
    this.largeGens.delete(id);
    this.savedVersions.delete(id);
    this.metaDirty.delete(id);
    this.viewStates.delete(id);
    // Dispose after React has swapped the editor's model.
    if (model) setTimeout(() => model.dispose(), 0);
    if (this.state.tabs.length === 0) this.newUntitled();
    return true;
  }

  async closeOthers(id = this.state.activeId): Promise<void> {
    for (const t of [...this.state.tabs]) if (t.id !== id && !(await this.closeTab(t.id))) return;
  }

  async closeAll(): Promise<void> {
    for (const t of [...this.state.tabs]) if (!(await this.closeTab(t.id))) return;
  }

  private readonly largeGens = new Map<string, number>();

  /** Replaces a large-file tab's text. Appends (tail mode) keep the generation so views can index only the new part. */
  private setLargeText(id: string, text: string): void {
    this.largeTexts.set(id, text);
    this.largeGens.set(id, (this.largeGens.get(id) ?? 0) + 1);
  }

  /** Changes whenever a large-file tab's text is replaced rather than appended to. */
  largeGeneration(id: string): number {
    return this.largeGens.get(id) ?? 0;
  }

  getText(id: string): string {
    const m = this.models.get(id);
    if (m) return m.getValue(this.monaco.editor.EndOfLinePreference.LF);
    return this.largeTexts.get(id) ?? "";
  }

  // ---------------------------------------------------------------- open
  async open(): Promise<void> {
    const refs = await this.platform.fs.open({ multiple: true });
    await this.openRefs(refs);
  }

  async openRefs(refs: FileRef[]): Promise<void> {
    for (const r of refs) {
      try { await this.openRef(r); } catch (e) { this.toast(`Could not open ${r.name}: ${errorMessage(e)}`, "error"); }
    }
  }

  async openDropped(dt: DataTransfer): Promise<void> {
    const refs = (await this.platform.fs.fromDataTransfer?.(dt)) ?? [];
    await this.openRefs(refs);
  }

  findTabByRef(ref: FileRef): Tab | undefined {
    const key = (ref.path ?? ref.id).toLowerCase();
    return this.state.tabs.find((t) => t.fileRef && (t.fileRef.path ?? t.fileRef.id).toLowerCase() === key && t.kind !== "diff");
  }

  async openRef(
    ref: FileRef,
    opts: { activate?: boolean; id?: string; viewMode?: ViewMode; language?: string; encoding?: EncodingName; quietMissing?: boolean; fromSession?: boolean; reveal?: { line: number; column: number } } = {},
  ): Promise<string | null> {
    const existing = this.findTabByRef(ref);
    if (existing && !opts.encoding) {
      if (opts.activate !== false) this.activate(existing.id);
      if (opts.reveal) this.revealPosition(existing.id, opts.reveal.line, opts.reveal.column);
      return existing.id;
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.platform.fs.readBytes(ref);
    } catch (e) {
      if (e instanceof PermissionRequiredError) {
        // Placeholder tab with a "Grant access" overlay (web: FSA handles need a gesture after reload).
        return this.createTextTab({ id: opts.id, title: ref.name, text: "", fileRef: ref, language: opts.language ?? detectLanguage(ref.name), readOnly: true, needsPermission: true, activate: opts.activate, viewMode: opts.viewMode });
      }
      if (e instanceof FileNotFoundError && opts.quietMissing) {
        this.toast(`${ref.path ?? ref.name} no longer exists; its tab was not restored.`);
        return null;
      }
      throw e;
    }
    const info = decodeFile(bytes, opts.encoding);
    const language = opts.language ?? detectLanguage(ref.name, info.text.slice(0, 4000));
    const largeLimit = this.settings.largeFileThresholdMB * 1024 * 1024;
    if (!opts.fromSession) this.touchRecent(ref);
    if (bytes.length > largeLimit) {
      const id = opts.id ?? newId();
      this.setLargeText(id, info.text);
      this.addTab({
        id, kind: "large", title: ref.name, fileRef: ref, language, encoding: info.encoding, eol: info.eol, dirty: false,
        viewMode: opts.viewMode ?? (hasPreview(language) && ["csv", "tsv", "jsonl", "json"].includes(language) ? "preview" : "edit"),
        readOnly: true, sizeBytes: bytes.length,
      }, opts.activate !== false);
      if (!opts.fromSession) this.toast(`${ref.name} is ${(bytes.length / 1048576).toFixed(1)} MB: opened read-only in large-file mode (threshold ${this.settings.largeFileThresholdMB} MB).`);
      return id;
    }
    if (existing && opts.encoding) {
      // Reopen with a different encoding: replace content in place.
      const model = this.models.get(existing.id)!;
      model.setValue(info.text);
      updateTab(this.store, existing.id, { encoding: info.encoding, eol: info.eol });
      this.markSaved(existing.id);
      return existing.id;
    }
    const id = this.createTextTab({
      id: opts.id, title: ref.name, text: info.text, fileRef: ref, language, encoding: info.encoding, eol: info.eol,
      viewMode: opts.viewMode, activate: opts.activate, sizeBytes: bytes.length,
    });
    if (opts.reveal) this.revealPosition(id, opts.reveal.line, opts.reveal.column);
    return id;
  }

  /** Web: re-grant FSA permission for a restored tab, then load it. */
  async grantAccess(id: string): Promise<void> {
    const tab = this.getTab(id);
    if (!tab?.fileRef) return;
    const ok = (await this.platform.fs.ensurePermission?.(tab.fileRef, "readwrite")) ?? true;
    if (!ok) { this.toast("Permission was not granted.", "error"); return; }
    const bytes = await this.platform.fs.readBytes(tab.fileRef);
    const info = decodeFile(bytes);
    const model = this.models.get(id);
    if (model) model.setValue(info.text);
    updateTab(this.store, id, { needsPermission: false, readOnly: false, encoding: info.encoding, eol: info.eol, sizeBytes: bytes.length });
    this.markSaved(id);
    this.lint.schedule(id, 10);
  }

  async grantAllAccess(): Promise<void> {
    for (const t of this.state.tabs) if (t.needsPermission) await this.grantAccess(t.id);
  }

  touchRecent(ref: FileRef): void {
    const key = (ref.path ?? ref.id).toLowerCase();
    this.store.setState((s) => ({
      recent: [{ ref, openedAt: Date.now() }, ...s.recent.filter((r) => (r.ref.path ?? r.ref.id).toLowerCase() !== key)].slice(0, this.settings.recentLimit),
    }));
  }

  async openRecent(): Promise<void> {
    const recent = this.state.recent;
    if (recent.length === 0) { this.toast("No recent files."); return; }
    const id = await this.quickPick("Open recent file", recent.map((r) => ({ id: r.ref.id, label: r.ref.name, detail: r.ref.path ?? new Date(r.openedAt).toLocaleString() })));
    if (!id) return;
    const r = recent.find((x) => x.ref.id === id)!;
    const ref = (await this.platform.fs.resolve?.(r.ref.id)) ?? r.ref;
    try { await this.openRef(ref); }
    catch (e) {
      if (e instanceof FileNotFoundError) {
        this.store.setState((s) => ({ recent: s.recent.filter((x) => x.ref.id !== id) }));
      }
      throw e;
    }
  }

  // ---------------------------------------------------------------- save
  private encodeTab(tab: Tab, text: string): Uint8Array {
    return encodeFile(text, tab.encoding, tab.eol);
  }

  private async encodeWithFallback(tab: Tab, text: string): Promise<Uint8Array | null> {
    try {
      return this.encodeTab(tab, text);
    } catch (e) {
      if (!(e instanceof UnencodableCharacterError)) throw e;
      const r = await this.confirm("Encoding problem", `${e.message}\n\nSave as UTF-8 instead?`, [
        { id: "utf8", label: "Save as UTF-8", primary: true },
        { id: "cancel", label: "Cancel" },
      ]);
      if (r !== "utf8") return null;
      updateTab(this.store, tab.id, { encoding: "utf-8" });
      return encodeFile(text, "utf-8", tab.eol);
    }
  }

  async save(id: string | null = this.state.activeId): Promise<boolean> {
    const tab = this.getTab(id);
    if (!tab || !id || tab.kind !== "text" || tab.needsPermission) return false;
    if (tab.isSettings) return this.saveSettingsTab(id);
    // Writing a followed file back would race the program appending to it.
    if (this.tails.has(id)) { this.toast("Tail mode is on: turn it off before saving this file."); return false; }
    if (!tab.fileRef || !this.platform.fs.canWriteInPlace) return this.saveAs(id);
    const text = this.getText(id);
    const bytes = await this.encodeWithFallback(tab, text);
    if (!bytes) return false;
    try {
      this.lastWrite.set(id, Date.now());
      await this.platform.fs.writeBytes(tab.fileRef, bytes);
    } catch (e) {
      if (e instanceof PermissionRequiredError && (await this.platform.fs.ensurePermission?.(tab.fileRef, "readwrite"))) {
        await this.platform.fs.writeBytes(tab.fileRef, bytes);
      } else throw e;
    }
    this.markSaved(id);
    updateTab(this.store, id, { sizeBytes: bytes.length });
    this.lint.schedule(id, 0);
    return true;
  }

  async saveAs(id: string | null = this.state.activeId): Promise<boolean> {
    const tab = this.getTab(id);
    if (!tab || !id || tab.kind !== "text") return false;
    const text = this.getText(id);
    const bytes = await this.encodeWithFallback(tab, text);
    if (!bytes) return false;
    const suggested = tab.fileRef?.name ?? suggestName(tab);
    const ref = await this.platform.fs.saveAs(bytes, suggested);
    if (!ref) return false;
    const language = tab.languagePinned ? tab.language : detectLanguage(ref.name, text.slice(0, 4000));
    this.watchers.get(id)?.();
    updateTab(this.store, id, { fileRef: ref, title: ref.name, untitledIndex: undefined, language, sizeBytes: bytes.length });
    const model = this.models.get(id);
    if (model && model.getLanguageId() !== language) this.monaco.editor.setModelLanguage(model, language);
    this.markSaved(id);
    this.touchRecent(ref);
    this.startWatching(id, ref);
    this.lint.schedule(id, 0);
    return true;
  }

  async saveAll(): Promise<void> {
    for (const t of this.state.tabs) if (t.dirty && t.kind === "text") if (!(await this.save(t.id))) return;
  }

  async reload(id: string | null = this.state.activeId): Promise<void> {
    const tab = this.getTab(id);
    if (!tab?.fileRef || !id) return;
    if (this.tails.has(id)) { await this.loadTailBase(id); return; }
    if (tab.dirty && (await this.confirm("Reload", `Discard unsaved changes to ${tab.title} and reload from disk?`)) !== "ok") return;
    const bytes = await this.platform.fs.readBytes(tab.fileRef);
    const info = decodeFile(bytes, tab.encoding === "windows-1252" ? undefined : undefined);
    if (tab.kind === "large") {
      this.setLargeText(id, info.text);
      updateTab(this.store, id, { sizeBytes: bytes.length, externalChange: false });
      return;
    }
    const model = this.models.get(id);
    if (model) {
      // pushEditOperations keeps undo history so a reload can be undone.
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: info.text }], () => null);
    }
    updateTab(this.store, id, { encoding: info.encoding, eol: info.eol, sizeBytes: bytes.length });
    this.markSaved(id);
  }

  private startWatching(id: string, ref: FileRef): void {
    const fs = this.platform.fs;
    if (!fs.canWatch || !fs.watch) return;
    this.watchers.get(id)?.();
    const off = fs.watch(ref, () => { void this.onExternalChange(id); });
    this.watchers.set(id, off);
  }

  private async onExternalChange(id: string): Promise<void> {
    const tab = this.getTab(id);
    if (!tab || tab.externalChange) return;
    if (this.tails.has(id)) { void this.pollTail(id); return; }
    if (Date.now() - (this.lastWrite.get(id) ?? 0) < 2000) return; // our own save
    updateTab(this.store, id, { externalChange: true });
    const r = await this.confirm("File changed on disk", `${tab.fileRef?.path ?? tab.title} was modified by another program.${tab.dirty ? "\n\nReloading discards your unsaved changes." : ""}`, [
      { id: "reload", label: "Reload", primary: true },
      { id: "keep", label: "Keep my version" },
    ]);
    if (r === "reload") {
      if (tab.dirty) this.metaDirty.delete(id);
      const t = this.getTab(id);
      if (t) {
        updateTab(this.store, id, { dirty: false });
        await this.reload(id).catch((e) => this.toast(errorMessage(e), "error"));
      }
    } else updateTab(this.store, id, { externalChange: false });
  }

  // ---------------------------------------------------------------- tail mode
  /** Tail mode needs a file on disk and a provider that can read from an offset. */
  canTail(id: string | null = this.state.activeId): boolean {
    const tab = this.getTab(id);
    return !!tab?.fileRef && (tab.kind === "text" || tab.kind === "large") && !tab.needsPermission && !tab.isSettings && !!this.platform.fs.readFrom;
  }

  isTailing(id: string | null = this.state.activeId): boolean {
    return !!id && this.tails.has(id);
  }

  async toggleTail(id: string | null = this.state.activeId): Promise<void> {
    if (!id) return;
    if (this.tails.has(id)) this.stopTail(id);
    else await this.startTail(id);
  }

  /**
   * Follows a file like `Get-Content -Wait`: the tab turns read-only, data appended on disk is added to the end, and
   * the view keeps scrolling while it is at the bottom. A file that shrinks (truncated or rotated) is reloaded.
   */
  async startTail(id: string): Promise<void> {
    const tab = this.getTab(id);
    if (!tab || this.tails.has(id)) return;
    if (!this.canTail(id)) {
      this.toast(this.platform.fs.readFrom ? "Tail mode needs a file opened from disk." : "Tail mode is not available here.");
      return;
    }
    if (tab.dirty) {
      const r = await this.confirm("Tail mode", `Discard unsaved changes to ${tab.title} and follow the file on disk?`);
      if (r !== "ok") return;
      this.metaDirty.delete(id);
    }
    const st: TailState = {
      offset: 0, decode: createStreamDecoder(tab.encoding), eol: new LineBreakNormalizer(),
      timer: this.tailTimer(id), busy: false, again: false, wasReadOnly: !!tab.readOnly, head: new Uint8Array(0),
    };
    this.tails.set(id, st);
    updateTab(this.store, id, { tail: true, readOnly: true, externalChange: false });
    try {
      await this.loadTailBase(id);
    } catch (e) {
      this.stopTail(id, true);
      throw e;
    }
    this.followEnd(id, true);
    this.sessionDirty = true;
  }

  stopTail(id: string, quiet = false): void {
    const st = this.tails.get(id);
    if (!st) return;
    clearInterval(st.timer);
    this.tails.delete(id);
    const tab = this.getTab(id);
    if (tab) updateTab(this.store, id, { tail: undefined, readOnly: tab.kind === "large" ? true : st.wasReadOnly || undefined });
    if (!quiet) this.sessionDirty = true;
  }

  private tailTimer(id: string): ReturnType<typeof setInterval> {
    // Polling as well as watching: Windows directory notifications can lag for files another process holds open.
    return setInterval(() => { void this.pollTail(id); }, Math.max(200, this.settings.tail.intervalMs));
  }

  /** (Re)reads the whole file and replaces the buffer; the next poll reads from its end. */
  private async loadTailBase(id: string): Promise<void> {
    const st = this.tails.get(id);
    const tab = this.getTab(id);
    if (!st || !tab?.fileRef) return;
    const bytes = await this.platform.fs.readBytes(tab.fileRef);
    if (this.tails.get(id) !== st) return;
    const info = decodeFile(bytes, tab.encoding);
    st.offset = bytes.length;
    st.head = bytes.slice(0, TAIL_HEAD_BYTES);
    st.decode = createStreamDecoder(tab.encoding);
    st.eol.reset();
    if (tab.kind === "large") {
      this.setLargeText(id, info.text);
    } else {
      const model = this.models.get(id);
      if (!model) return;
      this.tailWriting = true;
      try { model.setValue(info.text); } finally { this.tailWriting = false; }
      this.markSaved(id);
    }
    updateTab(this.store, id, { sizeBytes: bytes.length, externalChange: false });
  }

  private async pollTail(id: string): Promise<void> {
    const st = this.tails.get(id);
    if (!st) return;
    if (st.busy) { st.again = true; return; }
    st.busy = true;
    try {
      do {
        st.again = false;
        const ref = this.getTab(id)?.fileRef;
        if (!ref || !this.platform.fs.readFrom) return;
        let r: { bytes: Uint8Array; size: number; head?: Uint8Array };
        try {
          r = await this.platform.fs.readFrom(ref, st.offset, st.head.length);
        } catch (e) {
          if (e instanceof FileNotFoundError) return; // rotated away; picked up again when it reappears
          throw e;
        }
        if (this.tails.get(id) !== st) return;
        // Shrunk, or cleared and refilled past the old size between two polls: read the whole file again.
        const replaced = r.size < st.offset || (!!r.head && !sameBytes(r.head, st.head));
        if (replaced) { await this.loadTailBase(id); this.followEnd(id, false); continue; }
        if (!r.bytes.length) continue;
        if (st.head.length < TAIL_HEAD_BYTES) {
          const more = r.bytes.subarray(0, TAIL_HEAD_BYTES - st.head.length);
          const head = new Uint8Array(st.head.length + more.length);
          head.set(st.head); head.set(more, st.head.length);
          st.head = head;
        }
        st.offset += r.bytes.length;
        this.appendTail(id, st.decode(r.bytes));
        if (st.offset < r.size) st.again = true; // the provider capped this read
      } while (st.again);
    } catch (e) {
      this.stopTail(id);
      this.toast(`Tail mode stopped: ${errorMessage(e)}`, "error");
    } finally {
      st.busy = false;
    }
  }

  private appendTail(id: string, decoded: string): void {
    const tab = this.getTab(id);
    if (!tab || !decoded) return;
    if (tab.kind === "large") {
      // Large-file view keeps the file's own line breaks and strips "\r" when it draws a line.
      this.largeTexts.set(id, (this.largeTexts.get(id) ?? "") + decoded); // append: same generation
      updateTab(this.store, id, { sizeBytes: this.tails.get(id)?.offset });
      return;
    }
    const model = this.models.get(id);
    const st = this.tails.get(id);
    if (!model || !st) return;
    const text = st.eol.push(decoded);
    if (!text) return;
    const editor = this.editorShowing(id);
    const lastLine = model.getLineCount();
    const atEnd = !editor || editor.getVisibleRanges().some((r) => r.endLineNumber >= lastLine - 1);
    const col = model.getLineMaxColumn(lastLine);
    this.tailWriting = true;
    try {
      // applyEdits: appended file data must not become an undo step.
      model.applyEdits([{ range: new this.monaco.Range(lastLine, col, lastLine, col), text }]);
    } finally { this.tailWriting = false; }
    updateTab(this.store, id, { sizeBytes: st.offset });
    if (atEnd) this.followEnd(id, false);
  }

  private followEnd(id: string, moveCursor: boolean): void {
    const editor = this.editorShowing(id);
    const model = this.models.get(id);
    if (!editor || !model) return;
    const line = model.getLineCount();
    if (moveCursor) editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLine(line);
  }

  // ---------------------------------------------------------------- grid write-back
  /**
   * Applies line operations from the CSV grid to a text tab as one undoable edit. Lines are 0-based and refer to the
   * buffer as LF-separated text. Returns the model's version afterwards, or null when the buffer cannot be edited.
   */
  applyLineOps(tabId: string, ops: LineOp[]): number | null {
    const tab = this.getTab(tabId);
    const model = this.models.get(tabId);
    if (!tab || !model || tab.kind !== "text" || tab.readOnly || this.tails.has(tabId)) return null;
    if (!ops.length) return model.getAlternativeVersionId();
    const R = this.monaco.Range;
    const count = model.getLineCount();
    const maxCol = (l: number) => model.getLineMaxColumn(l);
    const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
    for (const op of ops) {
      switch (op.kind) {
        case "replace": {
          if (op.endLine >= count) return null;
          edits.push({ range: new R(op.startLine + 1, 1, op.endLine + 1, maxCol(op.endLine + 1)), text: op.text });
          break;
        }
        case "delete": {
          if (op.endLine >= count) return null;
          if (op.endLine + 2 <= count) edits.push({ range: new R(op.startLine + 1, 1, op.endLine + 2, 1), text: "" });
          else if (op.startLine >= 1) edits.push({ range: new R(op.startLine, maxCol(op.startLine), op.endLine + 1, maxCol(op.endLine + 1)), text: "" });
          else edits.push({ range: new R(1, 1, op.endLine + 1, maxCol(op.endLine + 1)), text: "" });
          break;
        }
        case "insertAfter": {
          if (op.line >= count) return null;
          const l = op.line + 1;
          edits.push({ range: new R(l, maxCol(l), l, maxCol(l)), text: "\n" + op.text });
          break;
        }
        case "insertAtStart": {
          edits.push({ range: new R(1, 1, 1, 1), text: count === 1 && model.getLineLength(1) === 0 ? op.text : op.text + "\n" });
          break;
        }
      }
    }
    model.pushStackElement();
    model.pushEditOperations(null, edits, () => null);
    model.pushStackElement();
    return model.getAlternativeVersionId();
  }

  /** Undo/redo on a tab's model without needing a focused editor (used by the grid). */
  undoTab(tabId: string, redo = false): number | null {
    const model = this.models.get(tabId);
    const tab = this.getTab(tabId);
    if (!model || !tab || tab.readOnly) return null;
    void (redo ? model.redo() : model.undo());
    return model.getAlternativeVersionId();
  }

  // ---------------------------------------------------------------- encoding / EOL / language
  async pickEncoding(): Promise<void> {
    const tab = this.activeTab;
    if (!tab || tab.kind === "diff") return;
    const items: QuickPickItem[] = [];
    for (const e of ALL_ENCODINGS) items.push({ id: `convert:${e}`, label: `Convert to ${ENCODING_LABELS[e]}`, detail: e === tab.encoding ? "current" : "Changes how the file is saved" });
    if (tab.fileRef) for (const e of ALL_ENCODINGS) items.push({ id: `reopen:${e}`, label: `Reopen with ${ENCODING_LABELS[e]}`, detail: "Re-reads the bytes on disk with this encoding" });
    const pick = await this.quickPick("Encoding", items);
    if (!pick) return;
    const [mode, enc] = pick.split(":") as ["convert" | "reopen", EncodingName];
    if (mode === "convert") this.convertEncoding(enc);
    else if (tab.fileRef) {
      if (tab.dirty && (await this.confirm("Reopen", "Discard unsaved changes and reopen with a different encoding?")) !== "ok") return;
      await this.openRef(tab.fileRef, { encoding: enc });
    }
  }

  /** Changes the encoding used on save. Returns false when nothing changed. */
  convertEncoding(enc: EncodingName, id: string | null = this.state.activeId): boolean {
    const tab = this.getTab(id);
    if (!tab || !id || tab.encoding === enc || tab.kind !== "text") return false;
    updateTab(this.store, id, { encoding: enc });
    this.markMetaDirty(id);
    return true;
  }

  setEol(eol: Eol, id: string | null = this.state.activeId): void {
    const tab = this.getTab(id);
    if (!tab || !id || tab.eol === eol || tab.readOnly) return;
    updateTab(this.store, id, { eol });
    this.models.get(id)?.setEOL(eol === "CRLF" ? this.monaco.editor.EndOfLineSequence.CRLF : this.monaco.editor.EndOfLineSequence.LF);
    this.markMetaDirty(id);
  }

  async pickEol(): Promise<void> {
    const pick = await this.quickPick("Line endings", [
      { id: "CRLF", label: "Windows (CRLF)" },
      { id: "LF", label: "Unix (LF)" },
    ]);
    if (pick) this.setEol(pick as Eol);
  }

  setLanguage(language: string, id: string | null = this.state.activeId): void {
    const tab = this.getTab(id);
    if (!tab || !id) return;
    updateTab(this.store, id, { language, languagePinned: true, viewMode: hasPreview(language) ? tab.viewMode : "edit" });
    const model = this.models.get(id);
    if (model) this.monaco.editor.setModelLanguage(model, language);
    this.lint.clear(id);
    this.lint.schedule(id, 0);
  }

  async pickLanguage(): Promise<void> {
    const ids = new Set([...Object.keys(LANGUAGE_LABELS), ...this.monaco.languages.getLanguages().map((l) => l.id)]);
    const items = [...ids].sort().map((id) => ({ id, label: LANGUAGE_LABELS[id] ?? this.monaco.languages.getLanguages().find((l) => l.id === id)?.aliases?.[0] ?? id, detail: id }));
    items.unshift({ id: "__auto", label: "Auto-detect", detail: "By extension, then content" });
    const pick = await this.quickPick("Language mode", items);
    if (!pick) return;
    if (pick === "__auto") {
      const tab = this.activeTab;
      if (!tab) return;
      this.setLanguage(detectLanguage(tab.fileRef?.name ?? tab.title, this.getText(tab.id).slice(0, 4000)));
      updateTab(this.store, tab.id, { languagePinned: false });
    } else this.setLanguage(pick);
  }

  setViewMode(mode: ViewMode, id: string | null = this.state.activeId): void {
    const tab = this.getTab(id);
    if (!tab || !id) return;
    if (mode !== "edit" && !hasPreview(tab.language)) { this.toast(`No preview for ${LANGUAGE_LABELS[tab.language] ?? tab.language}.`); return; }
    if (tab.kind === "large" && mode === "split") mode = "preview";
    updateTab(this.store, id, { viewMode: mode });
  }

  cycleViewMode(): void {
    const tab = this.activeTab;
    if (!tab) return;
    const folded = shownLayout(this.state) === "folded";
    const order: ViewMode[] = tab.kind === "large" || folded ? ["edit", "preview"] : ["edit", "preview", "split"];
    this.setViewMode(order[(order.indexOf(shownViewMode(tab, folded)) + 1) % order.length]);
  }

  // ---------------------------------------------------------------- editing helpers
  revealPosition(tabId: string, line: number, column = 1, length = 0): void {
    this.activate(tabId);
    const go = () => {
      const ed = this.editorShowing(tabId) ?? this.activeEditor;
      if (!ed || ed.getModel() !== this.models.get(tabId)) return false;
      ed.setSelection(new this.monaco.Selection(line, column, line, column + length));
      ed.revealLineInCenterIfOutsideViewport(line);
      ed.focus();
      return true;
    };
    if (!go()) setTimeout(go, 30);
    const tab = this.getTab(tabId);
    if (tab?.viewMode === "preview") this.setViewMode("edit", tabId);
  }

  /** Applies a text function to the selection (or whole document), as one undoable edit. */
  async transformText(fn: (s: string) => string | Promise<string>, opts: { wholeLines?: boolean; requireSelection?: boolean } = {}): Promise<void> {
    const ed = this.activeEditor;
    const model = ed?.getModel();
    if (!ed || !model) return;
    if (ed.getOption(this.monaco.editor.EditorOption.readOnly)) { this.toast("This tab is read-only."); return; }
    const sels = ed.getSelections() ?? [];
    const hasSel = sels.some((s) => !s.isEmpty());
    if (opts.requireSelection && !hasSel) { this.toast("Select some text first."); return; }
    const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
    const ranges = hasSel ? sels.filter((s) => !s.isEmpty()) : [model.getFullModelRange()];
    for (const r of ranges) {
      let range: Monaco.IRange = r;
      if (opts.wholeLines && hasSel) {
        const endLine = r.endColumn === 1 && r.endLineNumber > r.startLineNumber ? r.endLineNumber - 1 : r.endLineNumber;
        range = new this.monaco.Range(r.startLineNumber, 1, endLine, model.getLineMaxColumn(endLine));
      }
      const text = model.getValueInRange(range, this.monaco.editor.EndOfLinePreference.LF);
      const out = await fn(text);
      if (out !== text) edits.push({ range, text: out, forceMoveMarkers: true });
    }
    if (edits.length === 0) return;
    ed.pushUndoStop();
    ed.executeEdits("scratchpad", edits);
    ed.pushUndoStop();
  }

  /** The editor, when it holds text the user may change; a rendering shown alone gives way to the text first. */
  private writableEditor(): Monaco.editor.IStandaloneCodeEditor | undefined {
    const id = this.focusedTabId;
    const tab = this.getTab(id);
    if (!id || !tab || tab.readOnly) return undefined;
    if (tab.viewMode === "preview") this.setViewMode("edit", id);
    const ed = this.activeEditor;
    return ed && ed.getModel() === this.models.get(id) ? ed : undefined;
  }

  /** Replaces each selection with `text`, leaving the cursor `back` characters before its end. */
  insertText(text: string, back = 0): void {
    const ed = this.writableEditor();
    const selections = ed?.getSelections();
    if (!ed || !selections) return;
    ed.pushUndoStop();
    ed.executeEdits("scratchpad", selections.map((range) => ({ range, text, forceMoveMarkers: true })));
    ed.pushUndoStop();
    if (back) ed.setSelections(ed.getSelections()!.map((s) => { const at = s.positionColumn - back; return new this.monaco.Selection(s.positionLineNumber, at, s.positionLineNumber, at); }));
    ed.focus();
  }

  /** Markdown toolbar › Task: every selected line. */
  toggleTask(): void {
    const ed = this.writableEditor();
    const model = ed?.getModel();
    const sel = ed?.getSelection();
    if (!ed || !model || !sel) return;
    // A selection that ends at the start of a line does not include that line.
    const last = sel.endLineNumber > sel.startLineNumber && sel.endColumn === 1 ? sel.endLineNumber - 1 : sel.endLineNumber;
    const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
    for (let l = sel.startLineNumber; l <= last; l++) {
      const line = model.getLineContent(l);
      if (last > sel.startLineNumber && !line.trim()) continue;
      edits.push({ range: new this.monaco.Range(l, 1, l, line.length + 1), text: toggleTaskLine(line), forceMoveMarkers: true });
    }
    ed.pushUndoStop();
    ed.executeEdits("scratchpad", edits);
    ed.pushUndoStop();
    if (sel.isEmpty()) ed.setPosition({ lineNumber: sel.startLineNumber, column: model.getLineMaxColumn(sel.startLineNumber) });
    ed.focus();
  }

  /** Markdown toolbar › Table: below the cursor's line, with the first heading selected to type over. */
  insertTable(): void {
    const ed = this.writableEditor();
    const model = ed?.getModel();
    const pos = ed?.getPosition();
    if (!ed || !model || !pos) return;
    const end = model.getLineMaxColumn(pos.lineNumber);
    // Without a blank line before it, Markdown reads the table as part of the paragraph.
    const gap = model.getLineContent(pos.lineNumber).trim() ? "\n\n" : "";
    ed.pushUndoStop();
    ed.executeEdits("scratchpad", [{ range: new this.monaco.Range(pos.lineNumber, end, pos.lineNumber, end), text: `${gap}${TABLE_SNIPPET}\n`, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    const line = pos.lineNumber + gap.length;
    const at = model.getLineContent(line).indexOf("Column 1") + 1;
    if (at > 0) ed.setSelection(new this.monaco.Selection(line, at, line, at + "Column 1".length));
    ed.revealLineInCenterIfOutsideViewport(line);
    ed.focus();
  }

  /** The selection, or all of the file when nothing is selected. */
  async copyAll(): Promise<void> {
    const id = this.focusedTabId;
    if (!id) return;
    const ed = this.activeEditor;
    const sel = ed?.getModel() === this.models.get(id) ? ed?.getSelection() : null;
    const part = sel && !sel.isEmpty() ? ed!.getModel()!.getValueInRange(sel) : null;
    await navigator.clipboard.writeText(part ?? this.getText(id));
    this.toast(part === null ? "Copied the whole file." : "Copied the selection.", "success");
  }

  private sourceMark: Monaco.editor.IEditorDecorationsCollection | null = null;

  /** Marks the lines a grid cell comes from in the text beside it; null clears the mark. */
  markSource(tabId: string, lines: { from: number; to: number } | null | undefined): void {
    this.sourceMark?.clear();
    this.sourceMark = null;
    const ed = this.editors.get("left");
    if (!lines || !ed || ed.getModel() !== this.models.get(tabId)) return;
    this.sourceMark = ed.createDecorationsCollection([
      { range: new this.monaco.Range(lines.from, 1, lines.to, 1), options: { isWholeLine: true, className: "sp-source-line", linesDecorationsClassName: "sp-source-bar" } },
    ]);
    ed.revealLineInCenterIfOutsideViewport(lines.from);
  }

  triggerEditorAction(actionId: string): void {
    const ed = this.activeEditor;
    if (!ed) return;
    ed.focus();
    const action = ed.getAction(actionId);
    if (action) void action.run();
    else ed.trigger("scratchpad", actionId, null);
  }

  async formatDocument(): Promise<void> {
    const tab = this.activeTab;
    if (!tab) return;
    const formatter = this.lint.lintersFor(tab.language).find((l) => l.format);
    if (formatter?.format) {
      const uri = tab.fileRef?.path ?? tab.fileRef?.name ?? tab.title;
      const out = await formatter.format(this.getText(tab.id), uri);
      const model = this.models.get(tab.id);
      if (model) {
        this.activeEditor?.pushUndoStop();
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text: out }], () => null);
        this.activeEditor?.pushUndoStop();
      }
      return;
    }
    this.triggerEditorAction("editor.action.formatDocument");
  }

  // ---------------------------------------------------------------- compare / split
  async compareWith(): Promise<void> {
    const left = this.activeTab;
    if (!left || left.kind !== "text") { this.toast("Activate a text tab to compare."); return; }
    const others = this.state.tabs.filter((t) => t.kind === "text" && t.id !== left.id);
    if (others.length === 0) { this.toast("Open another tab to compare with."); return; }
    const pick = await this.quickPick(`Compare ${left.title} with…`, others.map((t) => ({ id: t.id, label: t.title, detail: t.fileRef?.path })));
    if (!pick) return;
    const right = this.getTab(pick)!;
    this.addTab({ id: newId("diff"), kind: "diff", title: `${left.title} ↔ ${right.title}`, language: left.language, encoding: "utf-8", eol: "CRLF", dirty: false, viewMode: "edit", diff: { left: left.id, right: right.id } });
  }

  toggleSplit(): void {
    const s = this.state.split;
    this.store.setState({ split: s.enabled ? { enabled: false, rightId: null } : { enabled: true, rightId: this.state.activeId } });
  }

  // ---------------------------------------------------------------- replace in tabs / search
  replaceInAllTabs(replacement: string): { tabId: string; title: string; count: number }[] {
    const q = this.state.search.query;
    const results: { tabId: string; title: string; count: number }[] = [];
    for (const tab of this.state.tabs) {
      if (tab.kind !== "text" || tab.readOnly) continue;
      const model = this.models.get(tab.id);
      if (!model) continue;
      const before = model.getValue(this.monaco.editor.EndOfLinePreference.LF);
      const { text, count } = replaceAllInText(before, q, replacement);
      if (count > 0) {
        // One undoable edit per model (spec §4.2).
        model.pushStackElement();
        model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
        model.pushStackElement();
      }
      results.push({ tabId: tab.id, title: tab.title, count });
    }
    return results;
  }

  private setSearch(patch: Partial<AppState["search"]>): void {
    this.store.setState((s) => ({ search: { ...s.search, ...patch } }));
  }

  async runSearch(): Promise<void> {
    const s = this.state.search;
    if (!s.query.pattern) return;
    this.searchAbort?.abort();
    const abort = new AbortController();
    this.searchAbort = abort;
    this.showPanel("search");
    this.setSearch({ running: true, hits: [], filesScanned: 0, error: undefined, preview: undefined, limitReached: false, collapsed: {} });
    const LIMIT = 20_000;
    let buffer: SearchHit[] = [];
    let total = 0;
    const flush = () => { if (buffer.length) { const b = buffer; buffer = []; this.store.setState((st) => ({ search: { ...st.search, hits: [...st.search.hits, ...b] } })); } };
    const timer = setInterval(flush, 120);
    try {
      if (s.scope === "openTabs") {
        let files = 0;
        for (const tab of this.state.tabs) {
          if (tab.kind !== "text" && tab.kind !== "large") continue;
          files++;
          for (const m of findMatches(this.getText(tab.id), s.query, LIMIT - total)) {
            buffer.push({ file: { id: `tab:${tab.id}`, name: tab.title, path: tab.fileRef?.path }, line: m.line, column: m.column, length: m.length, preview: m.lineText });
            total++;
          }
          if (total >= LIMIT) break;
        }
        flush();
        this.setSearch({ filesScanned: files, limitReached: total >= LIMIT });
      } else {
        const search = this.platform.search;
        const root = s.root ?? this.state.folderRoot;
        if (!search) throw new Error("Find in Files is not available on this platform.");
        if (!root) throw new Error("Choose a folder first.");
        const r = await search.search(root, s.query, (hit) => {
          if (total >= LIMIT) { abort.abort(); return; }
          buffer.push(hit); total++;
        }, abort.signal);
        flush();
        this.setSearch({ filesScanned: r.filesScanned, limitReached: total >= LIMIT });
      }
    } catch (e) {
      if (!abort.signal.aborted || total < LIMIT) this.setSearch({ error: e instanceof InvalidPatternError ? `Invalid pattern: ${e.message}` : errorMessage(e) });
    } finally {
      clearInterval(timer);
      flush();
      if (this.searchAbort === abort) this.setSearch({ running: false });
    }
  }

  cancelSearch(): void { this.searchAbort?.abort(); this.setSearch({ running: false }); }

  async openSearchHit(hit: SearchHit): Promise<void> {
    if (hit.file.id.startsWith("tab:")) { this.revealPosition(hit.file.id.slice(4), hit.line, hit.column, hit.length); return; }
    const id = await this.openRef(hit.file);
    if (id) this.revealPosition(id, hit.line, hit.column, hit.length);
  }

  async previewReplaceInFiles(): Promise<void> {
    const s = this.state.search;
    const root = s.root ?? this.state.folderRoot;
    if (!this.platform.search || !root) { this.toast("Choose a folder first.", "error"); return; }
    this.setSearch({ running: true, error: undefined });
    try {
      const preview = await this.platform.search.replaceAll(root, s.query, s.replacement, true);
      this.setSearch({ preview });
      if (preview.files.length === 0) this.toast("No matches to replace.");
    } catch (e) {
      this.setSearch({ error: errorMessage(e) });
    } finally {
      this.setSearch({ running: false });
    }
  }

  async applyReplaceInFiles(fileIds: string[]): Promise<void> {
    const s = this.state.search;
    const root = s.root ?? this.state.folderRoot;
    if (!this.platform.search || !root || !s.preview) return;
    // Files open with unsaved edits are skipped to avoid clobbering either version.
    const skipped: string[] = [];
    const ids = fileIds.filter((fid) => {
      const f = s.preview!.files.find((x) => x.file.id === fid)!;
      const tab = this.findTabByRef(f.file);
      if (tab?.dirty) { skipped.push(f.file.name); return false; }
      return true;
    });
    const r = await this.platform.search.replaceAll(root, s.query, s.replacement, false, ids);
    this.setSearch({ preview: undefined });
    for (const fid of ids) {
      const f = s.preview.files.find((x) => x.file.id === fid)!;
      const tab = this.findTabByRef(f.file);
      if (tab) await this.reload(tab.id).catch(() => undefined);
    }
    const errs = r.errors?.length ? ` ${r.errors.length} file(s) failed: ${r.errors.map((e) => e.file.name).join(", ")}.` : "";
    const sk = skipped.length ? ` Skipped (unsaved in a tab): ${skipped.join(", ")}.` : "";
    this.toast(`Replaced ${r.totalReplacements} occurrence(s) in ${r.written ?? 0} file(s).${errs}${sk}`, errs ? "error" : "success");
  }

  async pickFolder(): Promise<FileRef | null> {
    const ref = await this.platform.fs.pickFolder?.();
    if (!ref) return null;
    this.store.setState((s) => ({ folderRoot: ref, search: { ...s.search, root: ref }, sidebar: { open: true, view: "folder" } }));
    await this.loadWorkspaceLintConfig(ref);
    return ref;
  }

  /** Honors scratchpad.lint.json at the workspace root (spec §4.3 rule config). */
  private async loadWorkspaceLintConfig(root: FileRef): Promise<void> {
    try {
      const ref = await this.platform.fs.child?.(root, "scratchpad.lint.json");
      if (!ref) return;
      const cfg = JSON.parse(decodeFile(await this.platform.fs.readBytes(ref)).text) as { rules?: Record<string, string> };
      if (cfg.rules) {
        this.applySettings({ ...this.settings, lint: { ...this.settings.lint, rules: { ...this.settings.lint.rules, ...(cfg.rules as Settings["lint"]["rules"]) } } }, false);
        this.toast("Applied lint rules from scratchpad.lint.json.");
      }
    } catch (e) {
      this.toast(`scratchpad.lint.json: ${errorMessage(e)}`, "error");
    }
  }

  // ---------------------------------------------------------------- settings tab
  openSettings(): void {
    const existing = this.state.tabs.find((t) => t.isSettings);
    if (existing) { this.activate(existing.id); return; }
    const text = JSON.stringify(this.settings, null, 2) + "\n";
    this.createTextTab({ title: SETTINGS_TITLE, text, language: "json", isSettings: true });
  }

  private async saveSettingsTab(id: string): Promise<boolean> {
    try {
      const parsed = JSON.parse(this.getText(id)) as unknown;
      this.applySettings(mergeSettings(parsed));
      this.markSaved(id);
      this.toast("Settings saved.", "success");
      return true;
    } catch (e) {
      this.toast(`Settings not saved: ${errorMessage(e)}`, "error");
      return false;
    }
  }

  // ---------------------------------------------------------------- environment
  openEnvironment(activate = true): void {
    if (!this.platform.env) { this.toast("The Environment editor is desktop-only. On the web, open a .env file instead."); return; }
    const existing = this.state.tabs.find((t) => t.kind === "env");
    if (existing) { this.activate(existing.id); return; }
    this.addTab({ id: newId("env"), kind: "env", title: "Environment", language: "plaintext", encoding: "utf-8", eol: "CRLF", dirty: false, viewMode: "edit" }, activate);
  }

  // ---------------------------------------------------------------- run (desktop)
  private appendOutput(stream: "stdout" | "stderr" | "info", chunk: string): void {
    const parts = chunk.replace(/\r\n/g, "\n").split("\n");
    // The last part is open (no line break yet) unless the chunk ended with one.
    const endsClosed = parts[parts.length - 1] === "";
    if (endsClosed) parts.pop();
    const joinFirst = this.outputOpen === stream;
    this.outputOpen = endsClosed ? null : stream;
    this.store.setState((s) => {
      const lines = s.run.lines.slice(-5000);
      if (joinFirst && lines.length && parts.length) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = { stream, text: last.text + parts.shift()! };
      }
      for (const p of parts) lines.push({ stream, text: p });
      return { run: { ...s.run, lines } };
    });
  }

  async runScript(selectionOnly = false): Promise<void> {
    const runner = this.platform.runner;
    if (!runner) { this.toast("Running scripts is available in the desktop app only."); return; }
    if (this.state.run.running) { this.toast("A script is already running. Stop it first (Shift+F5)."); return; }
    const tab = this.activeTab;
    if (!tab || tab.kind !== "text") return;
    const settings = this.settings.run;
    let file: string | undefined;
    let text: string | undefined;
    let cwd: string | undefined;
    let args: string[] = [];
    if (selectionOnly) {
      const ed = this.activeEditor;
      const sel = ed?.getSelection();
      const model = ed?.getModel();
      if (!sel || !model || sel.isEmpty()) {
        // Notepad++/ISE: F8 with no selection runs the current line.
        const line = sel?.positionLineNumber ?? 1;
        text = model?.getLineContent(line) ?? "";
      } else text = model.getValueInRange(sel, this.monaco.editor.EndOfLinePreference.CRLF);
      cwd = tab.fileRef?.path ? dirname(tab.fileRef.path) : undefined;
    } else {
      if (tab.language !== "powershell" && !(await this.confirmRunNonPs(tab))) return;
      if (tab.dirty || !tab.fileRef) { if (!(await this.save(tab.id))) return; }
      const t2 = this.getTab(tab.id)!;
      file = t2.fileRef?.path;
      if (!file) { this.toast("Save the script to a local file before running it."); return; }
      cwd = dirname(file);
      if (runner.hasMarkOfTheWeb && (await runner.hasMarkOfTheWeb(file))) {
        const r = await this.confirm("Downloaded file", `${file} came from the internet (Mark of the Web). Run it anyway?`, [{ id: "run", label: "Run", primary: true }, { id: "cancel", label: "Cancel" }]);
        if (r !== "run") return;
      }
      if (settings.promptForParameters && runner.getParameters) {
        const params = await runner.getParameters(this.getText(tab.id)).catch(() => []);
        if (params.length) {
          const r = await this.dialog({
            title: "Script parameters",
            message: `Parameters for ${t2.title}`,
            fields: params.map((p) => ({ name: p.name, label: `${p.name} [${p.type}]${p.mandatory ? " *" : ""}`, value: p.defaultValue ?? "", type: p.isSwitch ? "checkbox" : "text", required: p.mandatory })),
            buttons: [{ id: "run", label: "Run", primary: true }, { id: "skip", label: "Run without" }, { id: "cancel", label: "Cancel" }],
          });
          if (r.button === "cancel") return;
          if (r.button === "run") args = buildPsArgs(params, r.values);
        }
      }
    }
    const title = selectionOnly ? `${tab.title} (selection)` : this.getTab(tab.id)!.title;
    this.startRun({ file, text, cwd, args, shell: settings.shell, loadProfile: settings.loadProfile, executionPolicyBypass: settings.executionPolicyBypass }, title);
  }

  /** Starts a run and records it in the in-memory run history when it exits. */
  private startRun(request: RunRequest, title: string): void {
    const runner = this.platform.runner;
    if (!runner) return;
    this.showPanel("output");
    const id = newId("run");
    const started = Date.now();
    this.outputOpen = null;
    this.store.setState((s) => ({
      run: { ...s.run, running: true, title, lines: [], startedAt: started, commandLine: undefined, exitCode: undefined, durationMs: undefined, viewing: undefined },
    }));
    this.runStopRequested = false;
    const handle = runner.run(request);
    this.runHandle = handle;
    handle.commandLine.then((cl) => this.store.setState((s) => ({ run: { ...s.run, commandLine: cl } })), () => undefined);
    handle.onStdout((c) => this.appendOutput("stdout", c));
    handle.onStderr((c) => this.appendOutput("stderr", c));
    handle.onExit((code) => {
      if (this.runHandle === handle) this.runHandle = undefined;
      const durationMs = Date.now() - started;
      const stopped = this.runStopRequested;
      const limit = Math.max(0, Math.floor(this.settings.run.historyLimit));
      this.store.setState((s) => {
        const record: RunRecord = { id, title, request, commandLine: s.run.commandLine, startedAt: started, durationMs, exitCode: code, stopped: stopped || undefined, lines: s.run.lines };
        return { run: { ...s.run, running: false, exitCode: code, durationMs, history: [record, ...s.run.history].slice(0, limit) } };
      });
    });
  }

  /** Runs a history entry again with the same script, arguments and options (newest entry when no id is given). */
  async rerun(id?: string): Promise<void> {
    if (!this.platform.runner) { this.toast("Running scripts is available in the desktop app only."); return; }
    if (this.state.run.running) { this.toast("A script is already running. Stop it first (Shift+F5)."); return; }
    const history = this.state.run.history;
    const record = id ? history.find((r) => r.id === id) : history[0];
    if (!record) { this.toast("No runs in this session yet."); return; }
    const file = record.request.file;
    if (file) {
      // Same rule as Run: the file on disk is what runs, so unsaved edits are saved first.
      const tab = this.state.tabs.find((t) => t.kind === "text" && t.fileRef?.path?.toLowerCase() === file.toLowerCase());
      if (tab?.dirty && !(await this.save(tab.id))) return;
    }
    this.startRun(record.request, record.title);
  }

  /** Shows a past run in the Output panel (undefined = the current or last run). */
  viewRun(id?: string): void {
    this.store.setState((s) => ({ run: { ...s.run, viewing: id && s.run.history.some((r) => r.id === id) ? id : undefined } }));
    this.showPanel("output");
  }

  clearRunHistory(): void {
    this.store.setState((s) => ({ run: { ...s.run, history: [], viewing: undefined } }));
  }

  async pickRunHistory(): Promise<void> {
    const history = this.state.run.history;
    if (!history.length) { this.toast(this.platform.runner ? "No runs in this session yet." : "Running scripts is available in the desktop app only."); return; }
    const picked = await this.quickPick("Run history (this session only): pick a run to view", history.map((r) => ({
      id: r.id,
      label: `${r.title} · ${r.stopped ? "stopped" : `exit ${r.exitCode ?? "?"}`}`,
      detail: `${new Date(r.startedAt).toLocaleTimeString()} · ${formatDuration(r.durationMs)} · ${r.lines.length} lines${r.request.args?.length ? ` · ${r.request.args.join(" ")}` : ""}`,
    })));
    if (picked) this.viewRun(picked);
  }

  private async confirmRunNonPs(tab: Tab): Promise<boolean> {
    if (tab.language === "sql" && this.platform.sql) { await this.runSql(); return false; }
    const r = await this.confirm("Run", `${tab.title} is not a PowerShell file (${LANGUAGE_LABELS[tab.language] ?? tab.language}). Run it with PowerShell anyway?`);
    return r === "ok";
  }

  async stopScript(): Promise<void> {
    if (!this.runHandle) return;
    this.runStopRequested = true;
    await this.runHandle.kill();
    this.appendOutput("info", "[stopped by user]\n");
  }

  // ---------------------------------------------------------------- SQL (desktop)
  async runSql(): Promise<void> {
    const sql = this.platform.sql;
    if (!sql) { this.toast("Running T-SQL is available in the desktop app only."); return; }
    const ed = this.activeEditor;
    const model = ed?.getModel();
    if (!model) return;
    const sel = ed?.getSelection();
    const text = sel && !sel.isEmpty() ? model.getValueInRange(sel) : model.getValue();
    const conns = await sql.listConnections();
    let connName = this.state.sql.connection;
    let conn = conns.find((c) => c.name === connName);
    if (!conn) {
      const pick = await this.quickPick("Connection (Entra ID / Active Directory Default)", [
        ...conns.map((c) => ({ id: c.name, label: c.name, detail: `${c.server} / ${c.database}` })),
        { id: "__new", label: "New connection…" },
      ]);
      if (!pick) return;
      if (pick === "__new") {
        const r = await this.dialog({
          title: "New connection",
          message: "Authentication uses Active Directory Default (Entra ID). No passwords are stored.",
          fields: [
            { name: "name", label: "Name", value: "", type: "text", required: true },
            { name: "server", label: "Server", value: "yourserver.database.windows.net", type: "text", required: true },
            { name: "database", label: "Database", value: "", type: "text", required: true },
          ],
          buttons: [{ id: "ok", label: "Save", primary: true }, { id: "cancel", label: "Cancel" }],
        });
        if (r.button !== "ok") return;
        conn = { name: r.values.name, server: r.values.server, database: r.values.database };
        await sql.saveConnections([...conns.filter((c) => c.name !== conn!.name), conn]);
      } else conn = conns.find((c) => c.name === pick)!;
      connName = conn.name;
    }
    this.showPanel("sql");
    this.store.setState((s) => ({ sql: { ...s.sql, running: true, error: undefined, connection: connName, resultSets: [], messages: [] } }));
    try {
      const r = await sql.query(conn, text, { readOnly: this.state.sql.readOnly });
      this.store.setState((s) => ({ sql: { ...s.sql, running: false, resultSets: r.resultSets, messages: r.messages, elapsedMs: r.elapsedMs } }));
    } catch (e) {
      this.store.setState((s) => ({ sql: { ...s.sql, running: false, error: errorMessage(e) } }));
    }
  }
}

function fakeViewState(st: SessionTab): Monaco.editor.ICodeEditorViewState {
  const pos = { lineNumber: st.cursor?.line ?? 1, column: st.cursor?.column ?? 1 };
  return {
    cursorState: [{ inSelectionMode: false, selectionStart: pos, position: pos }],
    viewState: { scrollLeft: 0, firstPosition: pos, firstPositionDeltaTop: 0, scrollTop: st.scrollTop ?? 0, scrollTopWithoutViewZones: st.scrollTop ?? 0 },
    contributionsState: {},
  } as unknown as Monaco.editor.ICodeEditorViewState;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try { return JSON.stringify(e); } catch { return String(e); }
}

function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : p;
}

const EXT_FOR_LANG: Record<string, string> = {
  sql: "sql", powershell: "ps1", json: "json", jsonl: "jsonl", csv: "csv", tsv: "tsv", markdown: "md", env: "env", yaml: "yml",
  xml: "xml", javascript: "js", typescript: "ts", csharp: "cs", html: "html", css: "css", python: "py", log: "log", x12: "edi",
};

function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "?";
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function suggestName(tab: Tab): string {
  const ext = EXT_FOR_LANG[tab.language] ?? "txt";
  return `${tab.title.replace(/[\\/:*?"<>|]/g, "_")}.${ext}`;
}

export function buildPsArgs(params: { name: string; isSwitch: boolean }[], values: Record<string, string>): string[] {
  const args: string[] = [];
  for (const p of params) {
    const v = values[p.name];
    if (p.isSwitch) { if (v === "true") args.push(`-${p.name}`); continue; }
    if (v === undefined || v === "") continue;
    args.push(`-${p.name}`, v);
  }
  return args;
}
