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

export function QuickPick() {
  const req = useApp((s) => s.quickPick);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { setQuery(""); setSel(0); setTimeout(() => input.current?.focus(), 0); }, [req]);
  const items = useMemo(() => {
    if (!req) return [];
    if (!query) return req.items;
    return req.items
      .map((it) => ({ it, s: Math.max(fuzzyScore(query, it.label), fuzzyScore(query, it.detail ?? "") - 50) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it);
  }, [req, query]);
  useEffect(() => { list.current?.querySelector(".sel")?.scrollIntoView({ block: "nearest" }); }, [sel]);
  if (!req) return null;
  const pick = (id: string | null) => req.resolve(id);
  return (
    <div className="sp-overlay" onMouseDown={() => pick(null)}>
      <div className="sp-quickpick" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={req.placeholder}>
        <input
          ref={input}
          className="sp-input"
          placeholder={req.placeholder}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setSel(0); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === "PageDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 10)); }
            else if (e.key === "PageUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 10)); }
            else if (e.key === "Enter") { e.preventDefault(); if (items[sel]) pick(items[sel].id); }
            else if (e.key === "Escape") { e.preventDefault(); pick(null); }
          }}
        />
        <div className="sp-quickpick-list" ref={list} role="listbox">
          {items.slice(0, 300).map((it, i) => (
            <div
              key={it.id}
              role="option"
              aria-selected={i === sel}
              className={`sp-quickpick-item${i === sel ? " sel" : ""}`}
              onMouseMove={() => setSel(i)}
              onClick={() => pick(it.id)}
            >
              <span className="label">{it.label}</span>
              {it.detail && <span className="detail">{it.detail}</span>}
              {it.keys && <span className="keys">{formatKey(it.keys)}</span>}
            </div>
          ))}
          {items.length === 0 && <div className="sp-quickpick-empty">No matches</div>}
        </div>
      </div>
    </div>
  );
}
