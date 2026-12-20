import { useMemo } from "react";
import { detectX12Separators, splitX12Segments } from "../../viewers/x12";

export function X12View({ text }: { text: string }) {
  const sep = useMemo(() => detectX12Separators(text), [text]);
  const segs = useMemo(() => splitX12Segments(text).slice(0, 200_000), [text]);
  const el = sep?.element ?? "*";
  return (
    <div className="sp-x12 sp-scroll-sync">
      <div className="sp-toolbar">
        <span>{segs.length.toLocaleString()} segments</span>
        {sep && <span className="muted">element "{sep.element}" · component "{sep.component}" · segment "{sep.segment}"</span>}
      </div>
      <ol className="sp-x12-list">
        {segs.map((s, i) => {
          const parts = s.split(el);
          return (
            <li key={i}>
              <span className="seg-id">{parts[0]}</span>
              {parts.slice(1).map((p, j) => (
                <span key={j}><span className="seg-sep">{el}</span><span className="seg-el" title={`${parts[0]}${String(j + 1).padStart(2, "0")}`}>{p}</span></span>
              ))}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
