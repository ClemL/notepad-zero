import { useState } from "react";
import { useApp, useController } from "./hooks";

export function TabBar() {
  const c = useController();
  const tabs = useApp((s) => s.tabs);
  const activeId = useApp((s) => s.activeId);
  const [dragId, setDragId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  return (
    <div className="sp-tabbar" role="tablist" onDoubleClick={(e) => { if (e.target === e.currentTarget) c.newUntitled(); }}>
      {tabs.map((t, i) => (
        <div
          key={t.id}
          role="tab"
          aria-selected={t.id === activeId}
          data-tab-id={t.id}
          className={`sp-tab${t.id === activeId ? " active" : ""}${t.dirty ? " dirty" : ""}${dragId === t.id ? " dragging" : ""}`}
          title={t.fileRef?.path ?? t.fileRef?.name ?? t.title}
          draggable
          onDragStart={(e) => { setDragId(t.id); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/x-scratchpad-tab", t.id); }}
          onDragEnd={() => setDragId(null)}
          onDragOver={(e) => { if (dragId) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
          onDrop={(e) => {
            const id = e.dataTransfer.getData("text/x-scratchpad-tab");
            if (id) { e.preventDefault(); e.stopPropagation(); c.moveTab(id, i); setDragId(null); }
          }}
          onMouseDown={(e) => {
            if (e.button === 1) { e.preventDefault(); void c.closeTab(t.id); }
            else if (e.button === 0) c.activate(t.id);
          }}
          onAuxClick={(e) => e.preventDefault()}
          onContextMenu={(e) => { e.preventDefault(); setMenu({ id: t.id, x: e.clientX, y: e.clientY }); }}
        >
          <span className="sp-tab-icon" aria-hidden>{t.kind === "diff" ? "⇄" : t.kind === "env" ? "⚙" : t.kind === "large" ? "▤" : t.needsPermission ? "🔒" : ""}</span>
          <span className="sp-tab-title">{t.title}</span>
          <button
            className="sp-tab-close"
            aria-label={`Close ${t.title}`}
            title={t.id === activeId ? c.commands.withKey("Close", "file.close") : "Close"}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); void c.closeTab(t.id); }}
          >
            {t.dirty ? "●" : "×"}
          </button>
        </div>
      ))}
      <button className="sp-tab-new" title={c.commands.withKey("New tab", "file.new")} aria-label="New tab" onClick={() => c.newUntitled()}>+</button>
      {menu && <TabContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** A file's own commands: right-click on its tab, or on its row in a list of files. */
export function TabContextMenu({ id, x, y, onClose }: { id: string; x: number; y: number; onClose: () => void }) {
  const c = useController();
  return (
    <div className="sp-context" style={{ left: x, top: y }} onMouseLeave={() => onClose()}>
      {[
        ["Close", () => c.closeTab(id)],
        ["Close Others", () => c.closeOthers(id)],
        ["Close All", () => c.closeAll()],
        ["Save", () => c.save(id)],
        ["Save As…", () => c.saveAs(id)],
        ["Reload from Disk", () => c.reload(id)],
        ["Clone to Other View", () => { c.activate(id); c.store.setState({ split: { enabled: true, rightId: id } }); }],
        ["Copy Full Path", () => { const t = c.getTab(id); void navigator.clipboard.writeText(t?.fileRef?.path ?? t?.fileRef?.name ?? t?.title ?? ""); }],
      ].map(([label, fn]) => (
        <button key={label as string} className="sp-menu-item" onClick={() => { onClose(); void (fn as () => unknown)(); }}>{label as string}</button>
      ))}
    </div>
  );
}
