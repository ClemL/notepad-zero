import { useEffect, useRef, useState } from "react";
import type { EditorController } from "../../editor/controller";
import type { Tab } from "../../session/store";
import { useApp, useController } from "../hooks";
import { useBackToClose } from "../backToClose";
import { formatBytes } from "../StatusBar";
import { TabContextMenu } from "../TabBar";
import { Icon, languageIcon } from "./Icon";

function describe(c: EditorController, tab: Tab): string {
  if (tab.needsPermission) return "Needs your permission";
  if (tab.kind === "large") return `Large file, ${formatBytes(tab.sizeBytes ?? 0)}`;
  if (tab.kind === "diff") return "Comparison";
  const model = c.models.get(tab.id);
  if (!model) return "";
  const last = Math.min(50, model.getLineCount());
  for (let l = 1; l <= last; l++) {
    // A minified file is one line of megabytes; the row shows a few words.
    const text = model.getValueInRange({ startLineNumber: l, startColumn: 1, endLineNumber: l, endColumn: 200 }).trim();
    if (text) return text;
  }
  return "Empty";
}

/** The first line with text in it, kept up to date while the file is edited. */
function useFirstLine(tab: Tab): string {
  const c = useController();
  const [line, setLine] = useState(() => describe(c, tab));
  useEffect(() => {
    setLine(describe(c, tab));
    let t: ReturnType<typeof setTimeout> | undefined;
    const sub = c.models.get(tab.id)?.onDidChangeContent(() => {
      if (t) clearTimeout(t);
      t = setTimeout(() => setLine(describe(c, tab)), 300);
    });
    return () => { sub?.dispose(); if (t) clearTimeout(t); };
  }, [c, tab]);
  return line;
}

function FileRow({ tab, index, onOpen, onMenu }: { tab: Tab; index: number; onOpen?: () => void; onMenu: (id: string, x: number, y: number) => void }) {
  const c = useController();
  const active = useApp((s) => s.activeId === tab.id);
  const line = useFirstLine(tab);
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => { if (active) row.current?.scrollIntoView({ block: "nearest" }); }, [active]);
  return (
    <li
      ref={row}
      className={active ? "sp-file active" : "sp-file"}
      draggable
      onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/x-scratchpad-tab", tab.id); }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("text/x-scratchpad-tab")) e.preventDefault(); }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData("text/x-scratchpad-tab");
        if (id) { e.preventDefault(); e.stopPropagation(); c.moveTab(id, index); }
      }}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void c.closeTab(tab.id); } }}
      onContextMenu={(e) => { e.preventDefault(); onMenu(tab.id, e.clientX, e.clientY); }}
    >
      <button className="sp-file-open" aria-current={active || undefined} title={tab.fileRef?.path ?? tab.title} onClick={() => { c.activate(tab.id); onOpen?.(); }}>
        <Icon name={languageIcon(tab.language)} />
        <span className="sp-file-text">
          <span className="sp-file-name">{tab.title}</span>
          <span className="sp-file-line">{line}</span>
        </span>
        {tab.dirty && <span className="sp-file-dot" role="img" aria-label="Unsaved changes" title="Unsaved changes" />}
      </button>
      <button className="sp-icon-btn sp-file-close" aria-label={`Close ${tab.title}`} title="Close" onClick={() => void c.closeTab(tab.id)}>×</button>
    </li>
  );
}

/** Every open file with its first line; the ones never saved to a file come last, under their own heading. */
export function OpenFiles({ filter = "", onOpen }: { filter?: string; onOpen?: () => void }) {
  const tabs = useApp((s) => s.tabs);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const q = filter.trim().toLowerCase();
  const shown = tabs.map((tab, index) => ({ tab, index })).filter(({ tab }) => !q || tab.title.toLowerCase().includes(q));
  const untitled = ({ tab }: { tab: Tab }) => tab.kind === "text" && !tab.fileRef && !tab.isSettings;
  const list = (rows: typeof shown, label: string) => (
    <ul className="sp-files" aria-label={label}>
      {rows.map(({ tab, index }) => <FileRow key={tab.id} tab={tab} index={index} onOpen={onOpen} onMenu={(id, x, y) => setMenu({ id, x, y })} />)}
    </ul>
  );
  const named = shown.filter((r) => !untitled(r));
  const loose = shown.filter(untitled);
  return (
    <div className="sp-files-scroll">
      {named.length > 0 && list(named, "Open files")}
      {loose.length > 0 && <><h3 className="sp-files-head">Not saved to a file</h3>{list(loose, "Not saved to a file")}</>}
      {!shown.length && <p className="sp-empty">{q ? "No open file has that name." : "No file is open."}</p>}
      {menu && <TabContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** The open files as a sheet from the bottom edge: how Folded switches files, and Switch File… everywhere. */
export function FilesSheet() {
  const open = useApp((s) => s.filesOpen);
  return open ? <FilesSheetView /> : null;
}

function FilesSheetView() {
  const c = useController();
  const count = useApp((s) => s.tabs.length);
  const box = useRef<HTMLDivElement>(null);
  const close = () => c.store.setState({ filesOpen: false });
  useBackToClose(true, close);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    (box.current?.querySelector<HTMLElement>("[aria-current]") ?? box.current?.querySelector<HTMLElement>("button"))?.focus();
    return () => { if (before?.isConnected) before.focus(); };
  }, []);
  const then = (id: string) => { close(); void c.commands.execute(id); };
  return (
    <div
      className="sp-overlay sp-overlay-sheet"
      onMouseDown={close}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const rows = [...(box.current?.querySelectorAll<HTMLElement>(".sp-file-open") ?? [])];
        const at = rows.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        rows[(at + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus();
      }}
    >
      <div className="sp-sheet" ref={box} role="dialog" aria-modal="true" aria-labelledby="sp-sheet-t" onMouseDown={(e) => e.stopPropagation()}>
        <div className="sp-sheet-head">
          <h2 id="sp-sheet-t">{count === 1 ? "1 open file" : `${count} open files`}</h2>
          <button className="sp-btn" onClick={() => then("file.new")}>New</button>
          <button className="sp-btn" onClick={() => then("file.open")}>Open…</button>
          <button className="sp-icon-btn" aria-label="Close" onClick={close}>×</button>
        </div>
        <OpenFiles onOpen={close} />
      </div>
    </div>
  );
}
