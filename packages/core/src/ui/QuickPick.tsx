import { useEffect, useMemo, useRef, useState } from "react";
import { useApp } from "./hooks";
import { formatKey } from "../commands/keys";

/** Fuzzy subsequence score: higher is better, -1 = no match. */
export function fuzzyScore(query: string, text: string): number {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const idx = t.indexOf(q);
  if (idx >= 0) return 1000 - idx - t.length / 100;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - (found - ti);
    ti = found + 1;
  }
  return score;
}

/** Rows drawn at once: enough for every command, few enough that a long recent list stays quick. */
const MOST = 300;

export function QuickPick() {
  const req = useApp((s) => s.quickPick);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => { setQuery(""); setSel(0); input.current?.focus(); }, [req]);
  const items = useMemo(() => {
    if (!req) return [];
    // "?" lists only what has a shortcut, as in the owner's other apps.
    const keysOnly = query.startsWith("?") && req.items.some((it) => it.keys);
    const q = keysOnly ? query.slice(1).trim() : query;
    const from = keysOnly ? req.items.filter((it) => it.keys) : req.items;
    if (!q) return from.slice(0, MOST);
    return from
      .map((it) => ({
        it,
        s: Math.max(fuzzyScore(q, it.label), it.group ? fuzzyScore(q, `${it.group}: ${it.label}`) - 20 : -1, fuzzyScore(q, it.detail ?? "") - 50),
      }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it)
      .slice(0, MOST);
  }, [req, query]);
  useEffect(() => { list.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" }); }, [sel]);
  if (!req) return null;
  const pick = (id: string | null) => req.resolve(id);
  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && pick(null)}>
      <div className="palette sp-quickpick" role="dialog" aria-modal="true" aria-label={req.name}>
        <input
          ref={input}
          autoFocus
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="sp-quickpick-list"
          aria-activedescendant={items[sel] ? `sp-pick-${sel}` : undefined}
          aria-label={req.placeholder}
          autoComplete="off"
          spellCheck={false}
          placeholder={req.placeholder}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            const n = items.length;
            if (e.key === "ArrowDown") { e.preventDefault(); if (n) setSel((s) => (s + 1) % n); }
            else if (e.key === "ArrowUp") { e.preventDefault(); if (n) setSel((s) => (s + n - 1) % n); }
            else if (e.key === "PageDown") { e.preventDefault(); setSel((s) => Math.max(0, Math.min(n - 1, s + 10))); }
            else if (e.key === "PageUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 10)); }
            else if (e.key === "Enter") { e.preventDefault(); if (items[sel]) pick(items[sel].id); }
            else if (e.key === "Tab") e.preventDefault();
            else if (e.key === "Escape") { e.preventDefault(); pick(null); }
            // The key that opened it closes it, and the browser's own Ctrl+K stays out of the way.
            else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); pick(null); }
          }}
        />
        <ul ref={list} id="sp-quickpick-list" role="listbox" aria-label={req.name}>
          {items.map((it, i) => (
            <li
              key={it.id}
              id={`sp-pick-${i}`}
              role="option"
              aria-selected={i === sel}
              className={i === sel ? "active" : undefined}
              onMouseMove={() => setSel(i)}
              onClick={() => pick(it.id)}
            >
              {it.group && <span className="palette-group">{it.group}</span>}
              <span className="palette-label">
                {it.label}
                {it.detail && <span className="palette-detail">{it.detail}</span>}
              </span>
              {it.keys && <kbd>{formatKey(it.keys)}</kbd>}
            </li>
          ))}
          {items.length === 0 && <li className="palette-empty">No matches</li>}
        </ul>
      </div>
    </div>
  );
}
