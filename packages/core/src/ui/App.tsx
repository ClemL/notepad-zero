import { useEffect, useLayoutEffect, useState } from "react";
import { DisplaySettingsDialog } from "./DisplaySettings";
import { ControllerContext, useApp, useController } from "./hooks";
import { MenuBar } from "./MenuBar";
import { TabBar } from "./TabBar";
import { EditorArea } from "./EditorPane";
import { StatusBar } from "./StatusBar";
import { BottomPanel } from "./BottomPanel";
import { Sidebar } from "./Sidebar";
import { QuickPick } from "./QuickPick";
import { Dialogs, Toasts } from "./Dialogs";
import { useBackToClose } from "./backToClose";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { DataHeader, DocHeader, FileList, FoldedHeader, KeyRow, MarkdownBar } from "./layouts/chrome";
import { shownLayout, SMALL_SCREEN } from "../settings/layout";
import { FilesSheet } from "./layouts/OpenFiles";
import type { EditorController } from "../editor/controller";
import type { EditorCommand } from "../commands/builtin";

function isMonacoTarget(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && !!t.closest(".monaco-editor");
}

/** The command a standard page key runs, outside the editor and text fields. */
function pageCommand(e: KeyboardEvent): string | undefined {
  if (e.altKey) return undefined;
  if (e.ctrlKey || e.metaKey) return !e.shiftKey && e.key.toLowerCase() === "k" ? "view.palette" : undefined;
  return e.key === "/" ? "view.palette" : e.key === "?" ? "help.shortcuts" : undefined;
}

function useGlobalKeys(c: EditorController) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = c.state;
      if (st.dialogs.length || st.quickPick || st.shortcutsOpen || st.displayOpen || st.filesOpen) return;
      const inMonaco = isMonacoTarget(e.target);
      const inOtherInput = !inMonaco && e.target instanceof HTMLElement && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT" || e.target.isContentEditable);
      // Ctrl+K, / and ? do the same in all of the owner's apps. The editor and text fields need them, so they work
      // everywhere else; a binding in settings.json on the same key wins.
      const cmd = (c.commands.match(e) ?? (inMonaco || inOtherInput ? undefined : c.commands.get(pageCommand(e) ?? ""))) as EditorCommand | undefined;
      if (!cmd) return;
      if (cmd.editorOnly && !inMonaco) return;
      if (inOtherInput && !cmd.global && !/^file\./.test(cmd.id)) return;
      // Capture phase + stopPropagation: our binding wins over Monaco's default for the same key (e.g. Ctrl+D).
      e.preventDefault();
      e.stopPropagation();
      void c.commands.execute(cmd.id);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [c]);
}

/** Follows folding, unfolding and resizing, so the layout changes without a reload. */
function useSmallScreen(c: EditorController) {
  useLayoutEffect(() => {
    const m = window.matchMedia(SMALL_SCREEN);
    const update = () => c.store.setState({ smallScreen: m.matches });
    update();
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, [c]);
}

function Shell() {
  const c = useController();
  const ready = useApp((s) => s.ready);
  const theme = useApp((s) => s.shownTheme);
  const [dropping, setDropping] = useState(false);
  const layout = useApp(shownLayout);
  useSmallScreen(c);
  useGlobalKeys(c);
  // Back closes what is open: on Android it would otherwise leave the app.
  useBackToClose(useApp((s) => !!s.quickPick), () => c.state.quickPick?.resolve(null));
  useBackToClose(useApp((s) => s.shortcutsOpen), () => c.store.setState({ shortcutsOpen: false }));
  useBackToClose(useApp((s) => s.displayOpen), () => c.store.setState({ displayOpen: false }));
  if (!ready) return <div className="sp-loading">Loading Scratchpad…</div>;
  return (
    <div
      className={`sp-app theme-${theme}`}
      data-layout={layout}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDropping(false); }}
      onDrop={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(false); void c.openDropped(e.dataTransfer); } }}
    >
      {layout === "tabs" && <><MenuBar /><TabBar /></>}
      {layout === "data" && <DataHeader />}
      {layout === "folded" && <FoldedHeader />}
      <div className="sp-main">
        {layout === "list" && <FileList />}
        <Sidebar />
        <div className="sp-center">
          {layout === "list" && <DocHeader />}
          <EditorArea />
          <MarkdownBar />
          <BottomPanel />
        </div>
      </div>
      {layout === "folded" ? <KeyRow /> : <StatusBar />}
      <FilesSheet />
      <QuickPick />
      <ShortcutsDialog />
      <DisplaySettingsDialog />
      <Dialogs />
      <Toasts />
      {dropping && <div className="sp-dropzone">Drop files to open</div>}
    </div>
  );
}

export function ScratchpadApp({ controller }: { controller: EditorController }) {
  return (
    <ControllerContext.Provider value={controller}>
      <Shell />
    </ControllerContext.Provider>
  );
}
