import { useEffect, useState } from "react";
import { useApp, useController } from "./hooks";
import type { FileRef } from "../providers";
import { extractSymbols } from "../editor/outline";
import { useTabText } from "./EditorPane";

export function Sidebar() {
  const c = useController();
  const sidebar = useApp((s) => s.sidebar);
  if (!sidebar.open) return null;
  return (
    <aside className="sp-sidebar">
      <div className="sp-panel-tabs">
        {c.platform.fs.pickFolder && <button className={sidebar.view === "folder" ? "active" : ""} onClick={() => c.store.setState({ sidebar: { open: true, view: "folder" } })}>Folder</button>}
        <button className={sidebar.view === "outline" ? "active" : ""} onClick={() => c.store.setState({ sidebar: { open: true, view: "outline" } })}>Outline</button>
        <span className="sp-status-spacer" />
        <button className="sp-icon-btn" onClick={() => c.store.setState({ sidebar: { ...sidebar, open: false } })} title={c.commands.withKey("Close sidebar", sidebar.view === "folder" ? "view.folder" : "view.outline")}>×</button>
      </div>
      {sidebar.view === "folder" ? <FolderTree /> : <Outline />}
    </aside>
  );
}

function FolderTree() {
  const c = useController();
  const root = useApp((s) => s.folderRoot);
  if (!root) return <div className="sp-empty"><button className="sp-btn" onClick={() => void c.pickFolder()}>Open Folder…</button></div>;
  return (
    <div className="sp-tree">
      <div className="sp-tree-root"><strong>{root.name}</strong> <button className="sp-link-btn" onClick={() => void c.pickFolder()}>change</button></div>
      <TreeNode node={root} depth={0} open />
    </div>
  );
}

function TreeNode({ node, depth, open: initiallyOpen = false }: { node: FileRef; depth: number; open?: boolean }) {
  const c = useController();
  const [open, setOpen] = useState(initiallyOpen);
  const [children, setChildren] = useState<FileRef[] | null>(null);
  useEffect(() => {
    if (!open || children || !c.platform.fs.listFolder) return;
    let cancelled = false;
    void (async () => {
      const list: FileRef[] = [];
      for await (const ch of c.platform.fs.listFolder!(node, { recursive: false })) { list.push(ch); if (list.length > 5000) break; }
      list.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1));
      if (!cancelled) setChildren(list);
    })().catch((e) => c.toast(String(e), "error"));
    return () => { cancelled = true; };
  }, [open, children, c, node]);
  if (depth === 0) return <>{children?.map((ch) => <TreeNode key={ch.id} node={ch} depth={1} />)}</>;
  const isDir = node.kind === "directory";
  return (
    <div>
      <div
        className="sp-tree-item"
        style={{ paddingLeft: depth * 12 }}
        onClick={() => (isDir ? setOpen(!open) : void c.openRef(node))}
        title={node.path ?? node.name}
      >
        <span className="twisty">{isDir ? (open ? "▾" : "▸") : ""}</span>
        <span>{node.name}</span>
      </div>
      {open && children?.map((ch) => <TreeNode key={ch.id} node={ch} depth={depth + 1} />)}
    </div>
  );
}

function Outline() {
  const c = useController();
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeId));
  const text = useTabText(tab?.kind === "text" ? tab : undefined, 500);
  const symbols = tab ? extractSymbols(text, tab.language) : [];
  if (!tab || tab.kind !== "text") return <div className="sp-empty">No outline.</div>;
  if (symbols.length === 0) return <div className="sp-empty">No symbols found for {tab.language}.</div>;
  return (
    <ul className="sp-outline">
      {symbols.map((s, i) => (
        <li key={i} style={{ paddingLeft: ((s.level ?? 1) - 1) * 12 + 8 }} onClick={() => c.revealPosition(tab.id, s.line)}>
          <span className={`kind ${s.kind}`}>{s.kind === "heading" ? "#" : s.kind === "class" ? "◆" : s.kind === "table" ? "▦" : "ƒ"}</span> {s.name}
          {s.detail && <span className="muted"> {s.detail}</span>}
        </li>
      ))}
    </ul>
  );
}
