import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApp, useController, useCommandsVersion } from "./hooks";
import type { Command, MenuId } from "../commands/registry";
import { formatKey, formatKeys } from "../commands/keys";
import { DisplaySettingsButton } from "./DisplaySettings";
import { Icon } from "./layouts/Icon";

/**
 * Alt plus the letter opens the menu. New, Compare and Word Wrap keep Alt+N, D and Z, and the editor's find keeps
 * Alt+C, W, R, L and P, so Encoding, Language and Run take a later letter.
 */
const MENUS: { id: MenuId; label: string; letter: string }[] = [
  { id: "file", label: "File", letter: "f" },
  { id: "edit", label: "Edit", letter: "e" },
  { id: "search", label: "Search", letter: "s" },
  { id: "view", label: "View", letter: "v" },
  { id: "encoding", label: "Encoding", letter: "o" },
  { id: "language", label: "Language", letter: "g" },
  { id: "tools", label: "Tools", letter: "t" },
  { id: "run", label: "Run", letter: "u" },
  { id: "help", label: "Help", letter: "h" },
];

/** For Keyboard Shortcuts: each menu that has items here, with its key. */
export const menuKeys = (commands: readonly Command[]) =>
  MENUS.filter((m) => commands.some((x) => x.menu?.id === m.id)).map((m) => ({ label: `${m.label} menu`, keys: formatKeys([`alt+${m.letter}`]) }));

function Underlined({ label, letter }: { label: string; letter: string }) {
  const at = label.toLowerCase().indexOf(letter);
  return <>{label.slice(0, at)}<u>{label[at]}</u>{label.slice(at + 1)}</>;
}

/** A menu near the right edge moves left until it fits, rather than hang off the screen. */
function keepOnScreen(menu: HTMLElement | null) {
  if (!menu) return;
  const over = menu.getBoundingClientRect().right - window.innerWidth + 4;
  if (over > 0) menu.style.marginLeft = `${-Math.ceil(over)}px`;
}

/**
 * The menus in a row, or behind one button when `slim`: the layouts without a menu bar put their own controls
 * (`children`) between that button and the search box.
 */
export function MenuBar({ slim = false, children }: { slim?: boolean; children?: ReactNode }) {
  const c = useController();
  useCommandsVersion();
  const suspended = useApp((s) => s.dialogs.length > 0 || !!s.quickPick || s.shortcutsOpen || s.displayOpen || s.filesOpen);
  const [open, setOpen] = useState<{ menu: MenuId; item: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const cmds = c.commands.all().filter((x) => x.menu);
  const itemsOf = (id: MenuId) => cmds.filter((x) => x.menu!.id === id).sort((a, b) => (a.menu!.group ?? 0) - (b.menu!.group ?? 0) || (a.menu!.order ?? 0) - (b.menu!.order ?? 0));
  const menus = MENUS.filter((m) => cmds.some((x) => x.menu!.id === m.id));
  const run = (id: string) => { setOpen(null); void c.commands.execute(id); };

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(null); };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  useEffect(() => {
    if (open) ref.current?.querySelector(".sp-menu-item.active")?.scrollIntoView({ block: "nearest" });
  }, [open]);

  // Focus stays in the editor while a menu is open, so a command acts on its selection; the keys are caught here.
  useEffect(() => {
    if (suspended) { setOpen(null); return; }
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey) {
        // Another shortcut (AltGr arrives as Ctrl+Alt).
        if (key !== "control" && key !== "meta") setOpen(null);
        return;
      }
      const letter = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : key;
      const byAlt = e.altKey && !e.shiftKey ? menus.find((m) => m.letter === letter) : undefined;
      if (byAlt) {
        e.preventDefault();
        e.stopPropagation();
        setOpen((o) => (o?.menu === byAlt.id ? null : { menu: byAlt.id, item: 0 }));
        return;
      }
      if (!open || key === "alt" || key === "shift" || /^f\d+$/.test(key)) return;
      // An open menu takes every key, so nothing is typed into the editor behind it.
      e.preventDefault();
      e.stopPropagation();
      const items = itemsOf(open.menu);
      const at = menus.findIndex((m) => m.id === open.menu);
      const step = (by: number) => setOpen({ menu: open.menu, item: (open.item + by + items.length) % items.length });
      const turn = (by: number) => setOpen({ menu: menus[(at + by + menus.length) % menus.length].id, item: 0 });
      if (key === "escape" || key === "tab") setOpen(null);
      else if (key === "arrowdown") step(1);
      else if (key === "arrowup") step(-1);
      else if (key === "home") setOpen({ menu: open.menu, item: 0 });
      else if (key === "end") setOpen({ menu: open.menu, item: items.length - 1 });
      else if (key === "arrowright") turn(1);
      else if (key === "arrowleft") turn(-1);
      else if (key === "enter" || key === " ") run(items[open.item].id);
      else {
        // A letter moves to the next item that starts with it.
        const next = [...items.slice(open.item + 1), ...items.slice(0, open.item + 1)].find((x) => x.title.toLowerCase().startsWith(key));
        if (next) setOpen({ menu: open.menu, item: items.indexOf(next) });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const head = (m: (typeof MENUS)[number]) => {
    const isOpen = open?.menu === m.id;
    return (
      <button
        key={m.id}
        className={isOpen ? "sp-menu-btn open" : "sp-menu-btn"}
        onMouseDown={(e) => { e.preventDefault(); setOpen(isOpen && !slim ? null : { menu: m.id, item: 0 }); }}
        // A press by keyboard or screen reader has no mousedown before it.
        onClick={(e) => { if (e.detail === 0) setOpen({ menu: m.id, item: 0 }); }}
        onMouseEnter={() => { if (open && !isOpen && !slim) setOpen({ menu: m.id, item: 0 }); }}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-keyshortcuts={`Alt+${m.letter.toUpperCase()}`}
      >
        <Underlined label={m.label} letter={m.letter} />
      </button>
    );
  };

  const dropdown = (m: (typeof MENUS)[number]) => {
    const items = itemsOf(m.id);
    return (
      <div className="sp-menu-dropdown" role="menu" aria-label={m.label} ref={slim ? undefined : keepOnScreen}>
        {items.map((it, i) => {
          const sep = i > 0 && (items[i - 1].menu!.group ?? 0) !== (it.menu!.group ?? 0);
          const keys = c.commands.shortcutsFor(it.id)[0];
          return (
            <div key={it.id}>
              {sep && <div className="sp-menu-sep" />}
              <button
                className={i === open?.item ? "sp-menu-item active" : "sp-menu-item"}
                role="menuitem"
                onMouseMove={() => { if (i !== open?.item) setOpen({ menu: m.id, item: i }); }}
                onClick={() => run(it.id)}
              >
                <span>{it.title}</span>
                {keys && <kbd>{formatKey(keys)}</kbd>}
              </button>
            </div>
          );
        })}
      </div>
    );
  };

  const opened = menus.find((m) => m.id === open?.menu);
  return (
    <div className={slim ? "sp-menubar slim" : "sp-menubar"} ref={ref} role={slim ? undefined : "menubar"}>
      {slim ? (
        <>
          <button
            className={open ? "sp-menu-btn sp-tool open" : "sp-menu-btn sp-tool"}
            aria-label="Menu"
            aria-haspopup="menu"
            aria-expanded={!!open}
            title="Menu (Alt and a menu's letter, such as Alt+F for File)"
            onMouseDown={(e) => { e.preventDefault(); setOpen(open ? null : { menu: menus[0].id, item: 0 }); }}
            onClick={(e) => { if (e.detail === 0) setOpen(open ? null : { menu: menus[0].id, item: 0 }); }}
          >
            <Icon name="menu" />
          </button>
          {opened && (
            <div className="sp-menu-panel">
              <div className="sp-menu-heads">{menus.map(head)}</div>
              {dropdown(opened)}
            </div>
          )}
          {children}
        </>
      ) : (
        menus.map((m) => <div key={m.id} className="sp-menu">{head(m)}{opened === m && dropdown(m)}</div>)
      )}
      <button
        type="button"
        className="omnibox"
        aria-label="Search or run a command"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+Shift+P Control+K"
        title={c.commands.withKey("Search or run a command", "view.palette")}
        // Keeps the editor's selection for the command that is chosen.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { setOpen(null); void c.commands.execute("view.palette"); }}
      >
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path d="M10.5 17a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13Zm4.8-1.7L21 21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <span className="omnibox-text">Search or run a command…</span>
        <kbd>{formatKey(c.commands.shortcutsFor("view.palette")[0] ?? "ctrl+k")}</kbd>
      </button>
      <DisplaySettingsButton />
    </div>
  );
}
