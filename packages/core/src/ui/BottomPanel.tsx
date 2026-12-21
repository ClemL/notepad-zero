import { useEffect, useMemo, useRef, useState } from "react";
import { useApp, useController } from "./hooks";
import type { PanelId } from "../session/store";
import type { SearchHit } from "../providers";
import { FindInFilesForm, ReplaceInTabsForm } from "./FindInFiles";
import { DataGrid } from "./viewers/GridView";
import { GridClient } from "../grid/client";
import type { LoadResult } from "../grid/protocol";

export function BottomPanel() {
  const c = useController();
  const panel = useApp((s) => s.panel);
  const hasRunner = !!c.platform.runner;
  const hasSql = !!c.platform.sql;
  const errorCount = useApp((s) => (s.activeId ? (s.diagnostics[s.activeId] ?? []).length : 0));
  const hitCount = useApp((s) => s.search.hits.length);
  if (!panel.open) return null;
  const tabs: { id: PanelId; label: string; show: boolean }[] = [
    { id: "problems", label: `Problems${errorCount ? ` (${errorCount})` : ""}`, show: true },
    { id: "search", label: `Search${hitCount ? ` (${hitCount.toLocaleString()})` : ""}`, show: true },
    { id: "replaceTabs", label: "Replace in Tabs", show: true },
    { id: "output", label: "Output", show: hasRunner },
    { id: "sql", label: "SQL Results", show: hasSql },
  ];
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = panel.height;
    const move = (ev: MouseEvent) => c.store.setState((s) => ({ panel: { ...s.panel, height: Math.max(100, Math.min(window.innerHeight - 160, h0 - (ev.clientY - y0))) } }));
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
  return (
    <div className="sp-panel" style={{ height: panel.height }}>
      <div className="sp-panel-resize" onMouseDown={startResize} />
      <div className="sp-panel-tabs" role="tablist">
        {tabs.filter((t) => t.show).map((t) => (
          <button key={t.id} role="tab" aria-selected={panel.active === t.id} className={panel.active === t.id ? "active" : ""} onClick={() => c.showPanel(t.id)}>{t.label}</button>
        ))}
        <span className="sp-status-spacer" />
        <button className="sp-icon-btn" title={c.commands.withKey("Close panel", "view.panel")} onClick={() => c.store.setState((s) => ({ panel: { ...s.panel, open: false } }))}>×</button>
      </div>
      <div className="sp-panel-body">
        {panel.active === "problems" && <ProblemsView />}
        {panel.active === "search" && <SearchView />}
        {panel.active === "replaceTabs" && <ReplaceInTabsForm />}
        {panel.active === "output" && hasRunner && <OutputView />}
        {panel.active === "sql" && hasSql && <SqlView />}
      </div>
    </div>
  );
}

function ProblemsView() {
  const c = useController();
  const [allTabs, setAllTabs] = useState(false);
  const activeId = useApp((s) => s.activeId);
  const diagnostics = useApp((s) => s.diagnostics);
  const tabs = useApp((s) => s.tabs);
  const list = allTabs ? tabs.flatMap((t) => (diagnostics[t.id] ?? []).map((d) => ({ d, t }))) : (activeId ? (diagnostics[activeId] ?? []).map((d) => ({ d, t: tabs.find((x) => x.id === activeId)! })) : []);
  return (
    <div className="sp-problems">
      <div className="sp-toolbar">
        <label className="sp-check"><input type="checkbox" checked={allTabs} onChange={(e) => setAllTabs(e.target.checked)} /> All open tabs</label>
        <span className="muted">{list.length} problem(s)</span>
      </div>
      <ul className="sp-list">
        {list.map(({ d, t }, i) => (
          <li key={i} className={`sev-${d.severity}`} onClick={() => c.revealPosition(t.id, d.line, d.col, d.endLine === d.line ? d.endCol - d.col : 0)}>
            <span className="sev">{d.severity === "error" ? "⊗" : d.severity === "warning" ? "⚠" : "ⓘ"}</span>
            <span className="msg">{d.message}</span>
            <span className="muted">{d.ruleId}{d.source ? ` · ${d.source}` : ""}</span>
            <span className="muted">{allTabs ? `${t.title} ` : ""}[{d.line}, {d.col}]</span>
          </li>
        ))}
        {list.length === 0 && <li className="muted">No problems detected.</li>}
      </ul>
    </div>
  );
}

function highlight(text: string, col: number, len: number) {
  const start = Math.max(0, col - 1);
  const pre = text.slice(Math.max(0, start - 80), start);
  return <>{start > 80 ? "…" : ""}{pre}<mark>{text.slice(start, start + len)}</mark>{text.slice(start + len, start + len + 200)}</>;
}

function SearchView() {
  const c = useController();
  const search = useApp((s) => s.search);
  const groups = useMemo(() => {
    const f = search.filter.toLowerCase();
    const m = new Map<string, { file: SearchHit["file"]; hits: SearchHit[] }>();
    for (const h of search.hits) {
      if (f && !h.preview.toLowerCase().includes(f) && !(h.file.path ?? h.file.name).toLowerCase().includes(f)) continue;
      const g = m.get(h.file.id) ?? { file: h.file, hits: [] };
      g.hits.push(h);
      m.set(h.file.id, g);
    }
    return [...m.values()];
  }, [search.hits, search.filter]);
  const setCollapsed = (id: string, v: boolean) => c.store.setState((s) => ({ search: { ...s.search, collapsed: { ...s.search.collapsed, [id]: v } } }));
  return (
    <div className="sp-search">
      <FindInFilesForm />
      <div className="sp-toolbar">
        <span className="muted">
          {search.running ? "Searching… " : ""}
          {search.hits.length.toLocaleString()} match(es) in {groups.length.toLocaleString()} file(s){search.filesScanned ? `, ${search.filesScanned.toLocaleString()} scanned` : ""}
          {search.limitReached ? " — result limit reached" : ""}
        </span>
        {search.error && <span className="error">{search.error}</span>}
        <input className="sp-input small" placeholder="Filter results" value={search.filter} onChange={(e) => c.store.setState((s) => ({ search: { ...s.search, filter: e.target.value } }))} />
        <button className="sp-btn small" onClick={() => c.store.setState((s) => ({ search: { ...s.search, collapsed: Object.fromEntries(groups.map((g) => [g.file.id, true])) } }))}>Collapse all</button>
        <button className="sp-btn small" onClick={() => c.store.setState((s) => ({ search: { ...s.search, collapsed: {} } }))}>Expand all</button>
      </div>
      <div className="sp-search-results">
        {groups.slice(0, 2000).map((g) => {
          const collapsed = !!search.collapsed[g.file.id];
          return (
            <div key={g.file.id} className="sp-search-group">
              <div className="sp-search-file" onClick={() => setCollapsed(g.file.id, !collapsed)}>
                <span>{collapsed ? "▸" : "▾"}</span>
                <strong>{g.file.name}</strong>
                <span className="muted">{g.file.path ?? ""}</span>
                <span className="badge">{g.hits.length}</span>
              </div>
              {!collapsed && g.hits.slice(0, 500).map((h, i) => (
                <div key={i} className="sp-search-hit" onClick={() => void c.openSearchHit(h)}>
                  <span className="ln">{h.line}</span>
                  <span className="mono">{highlight(h.preview, h.column, h.length)}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const LINK_RE = /(?:At\s+)?([A-Za-z]:\\[^:*?"<>|\r\n]+?\.(?:ps1|psm1|psd1)):(\d+)(?:\s+char:(\d+))?/;

function OutputView() {
  const c = useController();
  const run = useApp((s) => s.run);
  const runSettings = useApp((s) => s.settings.run);
  const end = useRef<HTMLDivElement>(null);
  const past = run.viewing ? run.history.find((r) => r.id === run.viewing) : undefined;
  const shown = past
    ? { lines: past.lines, commandLine: past.commandLine, exitCode: past.exitCode, durationMs: past.durationMs, running: false, stopped: past.stopped }
    : { lines: run.lines, commandLine: run.commandLine, exitCode: run.exitCode, durationMs: run.durationMs, running: run.running, stopped: run.history[0]?.startedAt === run.startedAt ? run.history[0]?.stopped : undefined };
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [shown.lines.length, run.viewing]);
  const openLink = async (path: string, line: number, col: number) => {
    const ref = { id: path, name: path.split(/[\\/]/).pop() ?? path, path };
    await c.openRef(ref, { reveal: { line, column: col } });
  };
  return (
    <div className="sp-output">
      <div className="sp-toolbar">
        <button className="sp-btn small primary" disabled={run.running} onClick={() => void c.commands.execute("run.script")}>▶ Save and Run (F5)</button>
        <button className="sp-btn small" disabled={run.running} onClick={() => void c.commands.execute("run.selection")}>Run Selection (F8)</button>
        <button className="sp-btn small" disabled={!run.running} onClick={() => void c.stopScript()}>■ Stop (Shift+F5)</button>
        <label className="sp-field">Shell
          <select className="sp-select" value={runSettings.shell} onChange={(e) => c.updateSettings({ run: { ...runSettings, shell: e.target.value as "pwsh" | "powershell" } })}>
            <option value="pwsh">pwsh (PowerShell 7)</option>
            <option value="powershell">powershell.exe (5.1)</option>
          </select>
        </label>
        <label className="sp-check"><input type="checkbox" checked={runSettings.loadProfile} onChange={(e) => c.updateSettings({ run: { ...runSettings, loadProfile: e.target.checked } })} /> Load profile</label>
        <label className="sp-check" title="Adds -ExecutionPolicy Bypass for this process only. Off by default."><input type="checkbox" checked={runSettings.executionPolicyBypass} onChange={(e) => c.updateSettings({ run: { ...runSettings, executionPolicyBypass: e.target.checked } })} /> ExecutionPolicy Bypass</label>
        <label className="sp-check"><input type="checkbox" checked={runSettings.promptForParameters} onChange={(e) => c.updateSettings({ run: { ...runSettings, promptForParameters: e.target.checked } })} /> Prompt for parameters</label>
        <button className="sp-btn small" disabled={!!past} onClick={() => c.store.setState((s) => ({ run: { ...s.run, lines: [] } }))}>Clear</button>
      </div>
      <div className="sp-toolbar sp-run-history" data-testid="run-history">
        <label className="sp-field">History
          <select className="sp-select" aria-label="Run history" value={run.viewing ?? ""} onChange={(e) => c.viewRun(e.target.value || undefined)}>
            <option value="">{run.running ? "Current run" : "Latest output"}</option>
            {run.history.map((r) => (
              <option key={r.id} value={r.id}>
                {new Date(r.startedAt).toLocaleTimeString()} · {r.title} · {r.stopped ? "stopped" : `exit ${r.exitCode ?? "?"}`}
              </option>
            ))}
          </select>
        </label>
        <button className="sp-btn small" disabled={run.running || !run.history.length} onClick={() => void c.rerun(run.viewing)} title={c.commands.withKey("Runs the same script, selection or arguments again", "run.rerun")}>↻ Re-run</button>
        <button className="sp-btn small" disabled={!run.history.length} onClick={() => c.clearRunHistory()}>Clear history</button>
        <span className="muted">Last {runSettings.historyLimit} runs, kept in memory for this session only; never written to disk.</span>
      </div>
      <div className="sp-output-body mono">
        {past && <div className="info">[history: {past.title} · started {new Date(past.startedAt).toLocaleString()}]</div>}
        {shown.commandLine && <div className="cmd">&gt; {shown.commandLine}</div>}
        {shown.lines.map((l, i) => {
          const m = LINK_RE.exec(l.text);
          return (
            <div key={i} className={l.stream}>
              {m ? (
                <>
                  {l.text.slice(0, m.index)}
                  <a href="#" onClick={(e) => { e.preventDefault(); void openLink(m[1], Number(m[2]), Number(m[3] ?? 1)); }}>{m[0]}</a>
                  {l.text.slice(m.index + m[0].length)}
                </>
              ) : l.text || "\u00a0"}
            </div>
          );
        })}
        {shown.exitCode !== undefined && !shown.running && (
          <div className={shown.exitCode === 0 ? "info" : "stderr"}>[{shown.stopped ? "stopped · " : ""}exit code {shown.exitCode ?? "?"} · {((shown.durationMs ?? 0) / 1000).toFixed(2)} s]</div>
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

function SqlView() {
  const c = useController();
  const sql = useApp((s) => s.sql);
  const [idx, setIdx] = useState(0);
  const client = useMemo(() => new GridClient(), []);
  useEffect(() => () => client.dispose(), [client]);
  const [info, setInfo] = useState<LoadResult | null>(null);
  const [gen, setGen] = useState(0);
  const rs = sql.resultSets[idx];
  useEffect(() => { setIdx(0); }, [sql.resultSets]);
  useEffect(() => {
    if (!rs) { setInfo(null); return; }
    void client.load({ kind: "table", columns: rs.columns, rows: rs.rows }).then((r) => { setInfo(r); setGen((g) => g + 1); });
  }, [client, rs]);
  return (
    <div className="sp-sqlpanel">
      <div className="sp-toolbar">
        <button className="sp-btn small primary" disabled={sql.running} onClick={() => void c.runSql()} title={c.commands.withKey("Execute the batch", "run.sql")}>▶ Execute</button>
        <label className="sp-check" title="Wraps the batch in BEGIN TRAN … ROLLBACK"><input type="checkbox" checked={sql.readOnly} onChange={(e) => c.store.setState((s) => ({ sql: { ...s.sql, readOnly: e.target.checked } }))} /> Read-only (rollback)</label>
        <span className="muted">{sql.connection ? `Connection: ${sql.connection}` : "No connection"}</span>
        <button className="sp-btn small" onClick={() => c.store.setState((s) => ({ sql: { ...s.sql, connection: undefined } }))}>Change connection</button>
        {sql.running && <span>Running…</span>}
        {sql.elapsedMs !== undefined && !sql.running && <span className="muted">{sql.elapsedMs} ms</span>}
        {sql.resultSets.length > 1 && (
          <select className="sp-select" value={idx} onChange={(e) => setIdx(Number(e.target.value))}>
            {sql.resultSets.map((r, i) => <option key={i} value={i}>Result {i + 1} ({r.rows.length} rows)</option>)}
          </select>
        )}
      </div>
      {sql.error && <pre className="sp-error">{sql.error}</pre>}
      {info && <DataGrid client={client} info={info} generation={gen} exportName="query.csv" />}
      {sql.messages.length > 0 && <pre className="sp-sql-messages">{sql.messages.join("\n")}</pre>}
    </div>
  );
}
