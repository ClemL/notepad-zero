import { useEffect, useState } from "react";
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
import { ShortcutsDialog } from "./ShortcutsDialog";
import type { EditorController } from "../editor/controller";
import type { EditorCommand } from "../commands/builtin";

function isMonacoTarget(t: EventTarget | null): boolean {
  return t instanceof HTMLElement && !!t.closest(".monaco-editor");
}

function useGlobalKeys(c: EditorController) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = c.state;
      if (st.dialogs.length || st.quickPick || st.shortcutsOpen || st.displayOpen) return;
      const cmd = c.commands.match(e) as EditorCommand | undefined;
      if (!cmd) return;
      const inMonaco = isMonacoTarget(e.target);
      const inOtherInput = !inMonaco && e.target instanceof HTMLElement && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.tagName === "SELECT" || e.target.isContentEditable);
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

function Shell() {
  const c = useController();
  const ready = useApp((s) => s.ready);
  const theme = useApp((s) => s.shownTheme);
  const [dropping, setDropping] = useState(false);
  useGlobalKeys(c);
  if (!ready) return <div className="sp-loading">Loading Scratchpad…</div>;
  return (
    <div
      className={`sp-app theme-${theme}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDropping(false); }}
      onDrop={(e) => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDropping(false); void c.openDropped(e.dataTransfer); } }}
    >
      <MenuBar />
      <TabBar />
      <div className="sp-main">
        <Sidebar />
        <div className="sp-center">
          <EditorArea />
          <BottomPanel />
        </div>
      </div>
      <StatusBar />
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
