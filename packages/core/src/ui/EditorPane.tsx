import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { textScale } from "../settings/display";
import type * as Monaco from "monaco-editor";
import { useApp, useController } from "./hooks";
import type { Tab } from "../session/store";
import type { Settings } from "../settings/settings";
import { MarkdownView } from "./viewers/MarkdownView";
import { GridView } from "./viewers/GridView";
import { EnvFileView } from "./viewers/EnvFileView";
import { X12View } from "./viewers/X12View";
import { LargeFileView } from "./LargeFileView";
import { DiffView } from "./DiffView";
import { hasPreview } from "../text/language";
import { shownLayout, shownViewMode } from "../settings/layout";

const EnvEditor = lazy(() => import("./EnvEditor").then((m) => ({ default: m.EnvEditor })));

function editorOptions(s: Settings, readOnly: boolean, folded: boolean, beside = ""): Monaco.editor.IStandaloneEditorConstructionOptions {
  return {
    automaticLayout: true,
    fontFamily: s.fontFamily,
    fontSize: Math.round(s.fontSize * textScale(s.textSize)),
    // Folded: no line fits, and the gutter and minimap would take a fifth of the width. Half a window has no room
    // for a minimap either, and prose beside its page is read, so it wraps.
    wordWrap: s.wordWrap || folded || beside === "markdown" ? "on" : "off",
    minimap: { enabled: s.minimap && !folded && !beside },
    renderWhitespace: s.renderWhitespace ? "all" : "selection",
    renderControlCharacters: true,
    readOnly,
    glyphMargin: !folded,
    folding: !folded,
    lineNumbersMinChars: folded ? 3 : 5,
    showFoldingControls: "mouseover",
    columnSelection: false,
    multiCursorModifier: "ctrlCmd",
    // Alt+drag = column selection (Notepad++), handled by Monaco when multiCursorModifier is ctrlCmd.
    smoothScrolling: true,
    scrollBeyondLastLine: false,
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: true },
    bracketPairColorization: { enabled: true },
    find: { addExtraSpaceOnTop: false, seedSearchStringFromSelection: "selection", autoFindInSelection: "multiline" },
    largeFileOptimizations: true,
    stickyScroll: { enabled: false },
    fixedOverflowWidgets: true,
    contextmenu: true,
    mouseWheelZoom: true,
  };
}

/** One Monaco editor instance per pane; models are swapped as the tab changes (view state preserved per tab). */
export function EditorHost({ pane, tabId, visible }: { pane: "left" | "right"; tabId: string | null; visible: boolean }) {
  const c = useController();
  const el = useRef<HTMLDivElement>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const shownTab = useRef<string | null>(null);
  const settings = useApp((s) => s.settings);
  const tab = useApp((s) => s.tabs.find((t) => t.id === tabId));
  const folded = useApp((s) => shownLayout(s) === "folded");
  /** The language, when its rendering is shown next to this editor. */
  const beside = pane === "left" && tab && hasPreview(tab.language) && shownViewMode(tab, folded) === "split" ? tab.language : "";
  const eolDecos = useRef<Monaco.editor.IEditorDecorationsCollection | null>(null);

  useEffect(() => {
    const monaco = c.monaco;
    const ed = monaco.editor.create(el.current!, { ...editorOptions(c.settings, false, shownLayout(c.state) === "folded"), model: null });
    editorRef.current = ed;
    c.editors.set(pane, ed);
    eolDecos.current = ed.createDecorationsCollection();
    const subs = [
      ed.onDidFocusEditorText(() => { c.activePane = pane; }),
      ed.onDidChangeCursorSelection((e) => {
        if (c.activePane !== pane && pane === "right") return;
        const sel = e.selection;
        const model = ed.getModel();
        const selLen = model && !sel.isEmpty() ? model.getValueLengthInRange(sel) : 0;
        c.store.setState({ cursor: { line: sel.positionLineNumber, column: sel.positionColumn, selection: selLen } });
      }),
    ];
    return () => {
      if (shownTab.current) c.rememberViewState(shownTab.current, ed.saveViewState());
      subs.forEach((s) => s.dispose());
      c.editors.delete(pane);
      ed.setModel(null);
      ed.dispose();
    };
  }, [c, pane]);

  // Swap models when the tab changes.
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed) return;
    const model = tabId ? c.models.get(tabId) ?? null : null;
    if (shownTab.current === tabId && ed.getModel() === model) return;
    if (shownTab.current && ed.getModel()) c.rememberViewState(shownTab.current, ed.saveViewState());
    ed.setModel(model);
    shownTab.current = model ? tabId : null;
    if (model && tabId) {
      const vs = c.recallViewState(tabId);
      if (vs) ed.restoreViewState(vs);
      if (visible) ed.focus();
    }
  }, [c, tabId, visible, tab?.kind]);

  useEffect(() => {
    editorRef.current?.updateOptions(editorOptions(settings, !!tab?.readOnly, folded, beside));
  }, [settings, tab?.readOnly, folded, beside]);

  useEffect(() => { if (visible) editorRef.current?.layout(); }, [visible]);

  // "Show EOL" (Notepad++): decorate visible line ends with ¶ CRLF/LF markers.
  useEffect(() => {
    const ed = editorRef.current;
    const deco = eolDecos.current;
    if (!ed || !deco) return;
    if (!settings.showEol || !tab) { deco.clear(); return; }
    const label = tab.eol === "CRLF" ? "CRLF" : "LF";
    const update = () => {
      const model = ed.getModel();
      if (!model) return;
      const ranges = ed.getVisibleRanges();
      const decos: Monaco.editor.IModelDeltaDecoration[] = [];
      for (const r of ranges) {
        for (let l = r.startLineNumber; l <= Math.min(r.endLineNumber, model.getLineCount() - 1); l++) {
          const col = model.getLineMaxColumn(l);
          decos.push({ range: new c.monaco.Range(l, col, l, col), options: { after: { content: label, inlineClassName: "sp-eol-marker" } } });
        }
      }
      deco.set(decos);
    };
    update();
    const subs = [ed.onDidScrollChange(update), ed.onDidChangeModelContent(update), ed.onDidChangeModel(update)];
    return () => { subs.forEach((s) => s.dispose()); deco.clear(); };
  }, [c, settings.showEol, tab?.eol, tabId, tab]);

  return <div className="sp-editor-host" ref={el} style={{ display: visible ? "block" : "none" }} data-pane={pane} />;
}

/** Re-renders previews when the model changes (debounced). */
export function useTabText(tab: Tab | undefined, delay = 300): string {
  const c = useController();
  const [text, setText] = useState(() => (tab ? c.getText(tab.id) : ""));
  useEffect(() => {
    if (!tab) return;
    setText(c.getText(tab.id));
    const model = c.models.get(tab.id);
    if (!model) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const sub = model.onDidChangeContent(() => {
      if (t) clearTimeout(t);
      t = setTimeout(() => setText(c.getText(tab.id)), delay);
    });
    return () => { sub.dispose(); if (t) clearTimeout(t); };
  }, [c, tab?.id, tab?.sizeBytes, tab?.kind, delay, tab]);
  return text;
}

export function Preview({ tab }: { tab: Tab }) {
  const text = useTabText(tab, tab.viewMode === "split" ? 400 : 50);
  switch (tab.language) {
    case "markdown":
      return <MarkdownView text={text} tab={tab} />;
    case "csv":
    case "tsv":
      return <GridView key={tab.id} tab={tab} text={text} kind="csv" />;
    case "json":
    case "jsonl":
      return <GridView key={tab.id} tab={tab} text={text} kind="json" />;
    case "env":
      return <EnvFileView text={text} />;
    case "x12":
      return <X12View text={text} />;
    default:
      return <div className="sp-empty">No preview for this language.</div>;
  }
}

function PermissionOverlay({ tab }: { tab: Tab }) {
  const c = useController();
  const count = useApp((s) => s.tabs.filter((t) => t.needsPermission).length);
  return (
    <div className="sp-permission">
      <p>The browser needs your permission again to read <strong>{tab.fileRef?.name}</strong>.</p>
      <div className="sp-row">
        <button className="sp-btn primary" onClick={() => void c.grantAccess(tab.id)}>Grant access</button>
        {count > 1 && <button className="sp-btn" onClick={() => void c.grantAllAccess()}>Grant access to all {count} files</button>}
        <button className="sp-btn" onClick={() => void c.closeTab(tab.id, { force: true })}>Close tab</button>
      </div>
    </div>
  );
}

export function EditorArea() {
  const c = useController();
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeId));
  const split = useApp((s) => s.split);
  const rightTab = useApp((s) => s.tabs.find((t) => t.id === (s.split.rightId ?? s.activeId)));
  const folded = useApp((s) => shownLayout(s) === "folded");
  const viewMode = tab && shownViewMode(tab, folded);
  const isText = tab?.kind === "text";
  const editVisible = !!tab && isText && !tab.needsPermission && viewMode !== "preview";
  const previewVisible = !!tab && (tab.kind === "text" || tab.kind === "large") && !tab.needsPermission && viewMode !== "edit";
  const editorWrap = useRef<HTMLDivElement>(null);
  const previewWrap = useRef<HTMLDivElement>(null);

  // Proportional scroll sync between editor and preview in split mode (spec §4.5).
  useEffect(() => {
    if (viewMode !== "split") return;
    const ed = c.editors.get("left");
    if (!ed) return;
    const sub = ed.onDidScrollChange((e) => {
      const pv = previewWrap.current?.querySelector<HTMLElement>(".sp-scroll-sync");
      if (!pv) return;
      const max = Math.max(1, e.scrollHeight - ed.getLayoutInfo().height);
      pv.scrollTop = (e.scrollTop / max) * (pv.scrollHeight - pv.clientHeight);
    });
    return () => sub.dispose();
  }, [c, tab?.id, viewMode]);

  return (
    <div className={`sp-editor-area${split.enabled ? " split" : ""}`}>
      <div className="sp-pane" onMouseDown={() => { c.activePane = "left"; }}>
        {tab?.externalChange && <div className="sp-banner">This file changed on disk.</div>}
        <div className={`sp-pane-body${viewMode === "split" && previewVisible && editVisible ? " side-by-side" : ""}`}>
          <div className="sp-pane-editor" ref={editorWrap} style={{ display: editVisible ? "flex" : "none" }}>
            <EditorHost pane="left" tabId={isText ? tab!.id : null} visible={editVisible} />
          </div>
          {previewVisible && tab && (
            <div className="sp-pane-preview" ref={previewWrap}>
              <Preview tab={tab} />
            </div>
          )}
          {tab?.kind === "large" && viewMode === "edit" && <LargeFileView tab={tab} />}
          {tab?.kind === "diff" && <DiffView tab={tab} />}
          {tab?.kind === "env" && (
            <Suspense fallback={<div className="sp-empty">Loading…</div>}>
              <EnvEditor />
            </Suspense>
          )}
          {tab?.needsPermission && <PermissionOverlay tab={tab} />}
        </div>
      </div>
      {split.enabled && (
        <div className="sp-pane right" onMouseDown={() => { c.activePane = "right"; }}>
          <div className="sp-pane-title">
            <span>{rightTab?.title ?? "—"}</span>
            <button className="sp-icon-btn" title={c.commands.withKey("Close split", "view.split")} onClick={() => c.toggleSplit()}>×</button>
          </div>
          <div className="sp-pane-body">
            <EditorHost pane="right" tabId={rightTab?.kind === "text" ? rightTab.id : null} visible={rightTab?.kind === "text"} />
            {rightTab && rightTab.kind !== "text" && <div className="sp-empty">Split view shows text tabs only.</div>}
          </div>
        </div>
      )}
    </div>
  );
}
