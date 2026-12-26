import { useApp, useController } from "./hooks";
import { ENCODING_LABELS } from "../text/encoding";
import { LANGUAGE_LABELS, hasPreview } from "../text/language";
import { useMarkdownBar } from "./layouts/chrome";

export function StatusBar() {
  const c = useController();
  const tab = useApp((s) => s.tabs.find((t) => t.id === s.activeId));
  const cursor = useApp((s) => s.cursor);
  const diags = useApp((s) => (s.activeId ? s.diagnostics[s.activeId] : undefined));
  const macro = useApp((s) => s.macro);
  const running = useApp((s) => s.run.running);
  // The other layouts and the Markdown toolbar have a view switch of their own.
  const viewsElsewhere = useApp((s) => s.settings.layout !== "tabs");
  const markdownBar = useMarkdownBar();
  const errors = diags?.filter((d) => d.severity === "error").length ?? 0;
  const warnings = diags?.filter((d) => d.severity === "warning").length ?? 0;
  const model = tab ? c.models.get(tab.id) : undefined;
  return (
    <div className="sp-statusbar" role="status">
      <button className="sp-status-item" onClick={() => c.showPanel("problems", true)} title={c.commands.withKey("Problems", "view.problems")}>
        ⊗ {errors} ⚠ {warnings}
      </button>
      {macro.recording && <span className="sp-status-item rec">● REC macro</span>}
      {running && <span className="sp-status-item">▶ Running…</span>}
      <span className="sp-status-spacer" />
      {tab && tab.kind !== "env" && tab.kind !== "diff" && (
        <>
          {tab.kind === "text" && (
            <span className="sp-status-item">
              Ln {cursor.line}, Col {cursor.column}{cursor.selection ? ` (${cursor.selection} selected)` : ""}
            </span>
          )}
          {model && <span className="sp-status-item">{model.getLineCount().toLocaleString()} lines</span>}
          {tab.sizeBytes !== undefined && <span className="sp-status-item">{formatBytes(tab.sizeBytes)}</span>}
          {!viewsElsewhere && !markdownBar && hasPreview(tab.language) && (
            <span className="sp-status-group" role="group" aria-label="View mode">
              {(tab.kind === "large" ? (["edit", "preview"] as const) : (["edit", "preview", "split"] as const)).map((m) => (
                <button key={m} className={`sp-status-item${tab.viewMode === m ? " on" : ""}`} onClick={() => c.setViewMode(m)}>
                  {m === "edit" ? "Edit" : m === "preview" ? "Preview" : "Split"}
                </button>
              ))}
            </span>
          )}
          <button className="sp-status-item" onClick={() => c.pickEol()} title="Line endings">{tab.eol === "CRLF" ? "Windows (CRLF)" : "Unix (LF)"}</button>
          <button className="sp-status-item" onClick={() => c.pickEncoding()} title="Encoding">{ENCODING_LABELS[tab.encoding]}</button>
          <button className="sp-status-item" onClick={() => c.pickLanguage()} title="Language mode">{LANGUAGE_LABELS[tab.language] ?? tab.language}</button>
          {(tab.tail || c.canTail(tab.id)) && (
            <button className={`sp-status-item${tab.tail ? " on" : ""}`} onClick={() => void c.toggleTail(tab.id)} title={tab.tail ? "Tail mode is following this file (read-only). Click to stop." : "Follow data appended to this file (tail mode)"} aria-pressed={!!tab.tail}>
              {tab.tail ? "● Tail" : "Tail"}
            </button>
          )}
          {tab.readOnly && !tab.tail && <span className="sp-status-item">Read-only</span>}
        </>
      )}
      <span className="sp-status-item muted">{c.platform.name === "web" ? "Web" : "Desktop"}</span>
    </div>
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
