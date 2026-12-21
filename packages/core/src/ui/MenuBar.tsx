import { useEffect, useRef, useState } from "react";
import { useController, useCommandsVersion } from "./hooks";
import type { MenuId } from "../commands/registry";
import { formatKey } from "../commands/keys";
import { DisplaySettingsButton } from "./DisplaySettings";

const MENUS: { id: MenuId; label: string }[] = [
  { id: "file", label: "File" },
  { id: "edit", label: "Edit" },
  { id: "search", label: "Search" },
  { id: "view", label: "View" },
  { id: "encoding", label: "Encoding" },
  { id: "language", label: "Language" },
  { id: "tools", label: "Tools" },
  { id: "run", label: "Run" },
  { id: "help", label: "Help" },
];

export function MenuBar() {
  const c = useController();
  useCommandsVersion();
  const [open, setOpen] = useState<MenuId | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  const cmds = c.commands.all().filter((x) => x.menu);
  return (
    <div className="sp-menubar" ref={ref} role="menubar">
      {MENUS.map((m) => {
        const items = cmds.filter((x) => x.menu!.id === m.id).sort((a, b) => (a.menu!.group ?? 0) - (b.menu!.group ?? 0) || (a.menu!.order ?? 0) - (b.menu!.order ?? 0));
        if (items.length === 0) return null;
        return (
          <div key={m.id} className="sp-menu">
            <button
              className={open === m.id ? "sp-menu-btn open" : "sp-menu-btn"}
              onMouseDown={(e) => { e.preventDefault(); setOpen(open === m.id ? null : m.id); }}
              onMouseEnter={() => { if (open) setOpen(m.id); }}
              aria-haspopup="true"
              aria-expanded={open === m.id}
            >
              {m.label}
            </button>
            {open === m.id && (
              <div className="sp-menu-dropdown" role="menu">
                {items.map((it, i) => {
                  const sep = i > 0 && (items[i - 1].menu!.group ?? 0) !== (it.menu!.group ?? 0);
                  const keys = c.commands.shortcutsFor(it.id)[0];
                  return (
                    <div key={it.id}>
                      {sep && <div className="sp-menu-sep" />}
                      <button
                        className="sp-menu-item"
                        role="menuitem"
                        onClick={() => { setOpen(null); void c.commands.execute(it.id); }}
                      >
                        <span>{it.title}</span>
                        {keys && <span className="sp-menu-key">{formatKey(keys)}</span>}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <span className="sp-menubar-spacer" />
      <DisplaySettingsButton />
    </div>
  );
}
