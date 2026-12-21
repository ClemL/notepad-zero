import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useController } from "./hooks";
import type { Tab } from "../session/store";
import { extendLineIndex, type LineIndex } from "../text/lineIndex";

const LINE_H = 19;

/** Read-only, virtualized view for files above the large-file threshold (spec §1.4). */
export function LargeFileView({ tab }: { tab: Tab }) {
  const c = useController();
  const text = c.largeTexts.get(tab.id) ?? "";
  const generation = c.largeGeneration(tab.id);
  // Line-start index. Tail mode only appends, so a longer text of the same generation is indexed from where the
  // last scan stopped instead of from the top.
  const index = useRef<LineIndex | null>(null);
  const { starts, count } = useMemo(() => {
    const ix = extendLineIndex(index.current, text, generation);
    index.current = ix;
    return { starts: ix.starts, count: ix.count };
  }, [text, generation]);
  const scroll = useRef<HTMLDivElement>(null);
  const virt = useVirtualizer({ count: count, getScrollElement: () => scroll.current, estimateSize: () => LINE_H, overscan: 40 });
  const [goto, setGoto] = useState("");
  const [find, setFind] = useState("");
  const [hit, setHit] = useState<{ line: number; col: number } | null>(null);
  const lastOffset = useRef(0);
  useEffect(() => { lastOffset.current = 0; setHit(null); }, [find]);
  // Tail mode: keep following the end while the view is at the bottom.
  const atBottom = useRef(true);
  const onScroll = () => {
    const el = scroll.current;
    if (el) atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - LINE_H * 2;
  };
  useEffect(() => {
    if (tab.tail && atBottom.current && count) virt.scrollToIndex(count - 1, { align: "end" });
  }, [tab.tail, count, virt]);

  const lineAt = (offset: number) => {
    let lo = 0, hi = count - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const findNext = () => {
    if (!find) return;
    let idx = text.toLowerCase().indexOf(find.toLowerCase(), lastOffset.current);
    if (idx < 0 && lastOffset.current > 0) { c.toast("Wrapped to the top."); idx = text.toLowerCase().indexOf(find.toLowerCase(), 0); }
    if (idx < 0) { c.toast("Not found."); return; }
    lastOffset.current = idx + 1;
    const line = lineAt(idx);
    setHit({ line, col: idx - starts[line] });
    virt.scrollToIndex(line, { align: "center" });
  };
  const lineText = (i: number) => text.slice(starts[i], i + 1 < count ? starts[i + 1] - 1 : text.length).replace(/\r$/, "");
  const gutter = String(count).length * 8 + 16;

  return (
    <div className="sp-large">
      <div className="sp-toolbar">
        <span className="muted">Large-file mode (read-only){tab.tail ? " · following (tail)" : ""} · {count.toLocaleString()} lines</span>
        <input className="sp-input small" placeholder="Go to line" value={goto} onChange={(e) => setGoto(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { const n = Math.max(1, Math.min(count, parseInt(goto, 10) || 1)); virt.scrollToIndex(n - 1, { align: "center" }); setHit({ line: n - 1, col: -1 }); } }} />
        <input className="sp-input small" placeholder="Find (Enter = next)" value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") findNext(); }} />
      </div>
      <div className="sp-large-scroll" ref={scroll} onScroll={onScroll}>
        <div style={{ height: virt.getTotalSize(), position: "relative", minWidth: "100%" }}>
          {virt.getVirtualItems().map((vi) => {
            const t = lineText(vi.index);
            const isHit = hit?.line === vi.index;
            return (
              <div key={vi.key} className={`sp-large-line${isHit ? " hit" : ""}`} style={{ transform: `translateY(${vi.start}px)`, height: LINE_H }}>
                <span className="ln" style={{ width: gutter }}>{vi.index + 1}</span>
                <span className="tx">
                  {isHit && hit.col >= 0 ? (<>{t.slice(0, hit.col)}<mark>{t.slice(hit.col, hit.col + find.length)}</mark>{t.slice(hit.col + find.length, 4000)}</>) : t.slice(0, 4000)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
