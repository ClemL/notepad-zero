import { useEffect, useMemo, useRef, useState } from "react";
import { useApp, useController } from "./hooks";
import { formatKeys } from "../commands/keys";
import { menuKeys } from "./MenuBar";
import type { EditorController } from "../editor/controller";

export interface ShortcutRow { label: string; keys: string }
export interface ShortcutSection { title: string; rows: ShortcutRow[] }

/** The keys all of the owner's apps share; the editor and text fields keep these three for typing. */
const PAGE_ROWS: ShortcutRow[] = [
  { label: "Command palette, outside the editor", keys: formatKeys(["ctrl+k", "/"]) },
  { label: "This list, outside the editor", keys: "?" },
];

/** Keys the editor answers to that no command or menu item names. */
const EDITOR_ROWS: ShortcutRow[] = [
  { label: "Undo", keys: formatKeys(["ctrl+z"]) },
  { label: "Redo", keys: formatKeys(["ctrl+y", "ctrl+shift+z"]) },
  { label: "Add a cursor above or below", keys: formatKeys(["ctrl+alt+arrowup", "ctrl+alt+arrowdown"]) },
  { label: "Close a menu, dialog or the find box", keys: formatKeys(["escape"]) },
];

/**
 * Every shortcut by section, built from the commands (so keybindings.json overrides show) plus the editor's
 * own keys. Sections follow the menus' order; a command without keys is left out.
 */
export function shortcutSections(c: EditorController): ShortcutSection[] {
  const sections = new Map<string, ShortcutRow[]>();
  for (const cmd of c.commands.all()) {
    const keys = c.commands.shortcutsFor(cmd.id);
    if (!keys.length) continue;
    const title = cmd.category ?? "Other";
    const rows = sections.get(title) ?? [];
    rows.push({ label: cmd.title, keys: formatKeys(keys) });
    sections.set(title, rows);
  }
  return [{ title: "Everywhere", rows: [...PAGE_ROWS, ...menuKeys(c.commands.all())] }, { title: "Editor", rows: EDITOR_ROWS }, ...[...sections].map(([title, rows]) => ({ title, rows }))];
}

export function ShortcutsDialog() {
  const open = useApp((s) => s.shortcutsOpen);
  return open ? <ShortcutsView /> : null;
}

function ShortcutsView() {
  const c = useController();
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const sections = useMemo(() => shortcutSections(c), [c]);
  const q = query.trim().toLowerCase();
  const shown = sections
    .map((s) => ({ ...s, rows: s.rows.filter((r) => !q || `${s.title} ${r.label} ${r.keys}`.toLowerCase().includes(q)) }))
    .filter((s) => s.rows.length);
  useEffect(() => {
    const back = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => {
      // Back to where F1 was pressed: usually the editor, so typing goes on.
      if (back?.isConnected) back.focus();
      else c.activeEditor?.focus();
    };
  }, [c]);
  const close = () => c.store.setState({ shortcutsOpen: false });
  return (
    <div
      className="sp-overlay"
      onMouseDown={close}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
    >
      <div className="sp-dialog sp-shortcuts" role="dialog" aria-modal="true" aria-labelledby="sp-shortcuts-t" onMouseDown={(e) => e.stopPropagation()}>
        <h2 id="sp-shortcuts-t">Keyboard Shortcuts</h2>
        <p className="sp-dialog-msg muted">
          F1 opens this list and Ctrl+Shift+P the command palette. Menus show each command's key beside it; change keys
          under Help › Edit Keybindings.
        </p>
        <input
          ref={input}
          className="sp-input"
          placeholder="Filter by command or key"
          aria-label="Filter shortcuts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="sp-shortcuts-list">
          {shown.map((s) => (
            <section key={s.title}>
              <h3>{s.title}</h3>
              <dl>
                {s.rows.map((r) => (
                  <div key={r.label}>
                    <dt>{r.label}</dt>
                    <dd><kbd>{r.keys}</kbd></dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {!shown.length && <p className="muted">No shortcut matches.</p>}
        </div>
        <div className="sp-dialog-buttons">
          <button className="sp-btn primary" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}
