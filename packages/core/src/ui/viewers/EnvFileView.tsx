import { useMemo, useState } from "react";
import { parseEnv, isSecretName } from "@scratchpad/lint-web";

/** Key/value grid for .env files with secret masking (spec §4.6, web). */
export function EnvFileView({ text }: { text: string }) {
  const { entries, diagnostics } = useMemo(() => parseEnv(text), [text]);
  const [revealed, setRevealed] = useState<Set<number>>(new Set());
  const [revealAll, setRevealAll] = useState(false);
  const dupLines = new Set(diagnostics.filter((d) => d.ruleId === "ENV.DuplicateKey").map((d) => d.line));
  return (
    <div className="sp-envfile sp-scroll-sync">
      <div className="sp-toolbar">
        <span>{entries.length} variables</span>
        <label className="sp-check"><input type="checkbox" checked={revealAll} onChange={(e) => setRevealAll(e.target.checked)} /> Reveal secrets</label>
      </div>
      <table className="sp-table">
        <thead><tr><th>Line</th><th>Key</th><th>Value</th></tr></thead>
        <tbody>
          {entries.map((e) => {
            const secret = isSecretName(e.key);
            const show = !secret || revealAll || revealed.has(e.line);
            return (
              <tr key={e.line} className={dupLines.has(e.line) ? "warn" : ""}>
                <td className="num">{e.line}</td>
                <td className="mono">{e.exported ? <span className="muted">export </span> : null}{e.key}</td>
                <td className="mono">
                  {show ? e.value : "••••••••"}
                  {secret && !revealAll && (
                    <button className="sp-link-btn" onClick={() => setRevealed((s) => { const n = new Set(s); if (n.has(e.line)) n.delete(e.line); else n.add(e.line); return n; })}>
                      {revealed.has(e.line) ? "hide" : "reveal"}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
