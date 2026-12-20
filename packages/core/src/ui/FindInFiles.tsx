import { useEffect, useMemo, useRef, useState } from "react";
import { useApp, useController } from "./hooks";
import type { SearchQuery } from "../providers";

function QueryOptions({ q, onChange }: { q: SearchQuery; onChange: (p: Partial<SearchQuery>) => void }) {
  return (
    <span className="sp-row tight">
      <button className={`sp-toggle${q.matchCase ? " on" : ""}`} title="Match case" aria-pressed={q.matchCase} onClick={() => onChange({ matchCase: !q.matchCase })}>Aa</button>
      <button className={`sp-toggle${q.wholeWord ? " on" : ""}`} title="Whole word" aria-pressed={q.wholeWord} onClick={() => onChange({ wholeWord: !q.wholeWord })}>ab</button>
      <button className={`sp-toggle${q.isRegex ? " on" : ""}`} title="Regular expression (JavaScript flavor; replace supports $1 and \1, \n, \t)" aria-pressed={q.isRegex} onClick={() => onChange({ isRegex: !q.isRegex })}>.*</button>
    </span>
  );
}

export function FindInFilesForm() {
  const c = useController();
  const search = useApp((s) => s.search);
  const folderRoot = useApp((s) => s.folderRoot);
  const input = useRef<HTMLInputElement>(null);
  const focusTick = useApp((s) => s.findInFilesOpen);
  useEffect(() => { if (focusTick) { input.current?.focus(); input.current?.select(); c.store.setState({ findInFilesOpen: false }); } }, [focusTick, c]);
  const setQ = (p: Partial<SearchQuery>) => c.store.setState((s) => ({ search: { ...s.search, query: { ...s.search.query, ...p } } }));
  const root = search.root ?? folderRoot;
  const canFolder = !!c.platform.search && !!c.platform.fs.pickFolder;
  return (
    <div className="sp-fif">
      <div className="sp-row">
        <input ref={input} className="sp-input" placeholder="Find" value={search.query.pattern} onChange={(e) => setQ({ pattern: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") void c.runSearch(); }} aria-label="Find in files" />
        <QueryOptions q={search.query} onChange={setQ} />
        <select className="sp-select" value={search.scope} onChange={(e) => c.store.setState((s) => ({ search: { ...s.search, scope: e.target.value as "folder" | "openTabs" } }))} aria-label="Scope">
          <option value="openTabs">Open tabs</option>
          {canFolder && <option value="folder">Folder</option>}
        </select>
        {search.scope === "folder" && (
          <>
            <button className="sp-btn small" onClick={() => void c.pickFolder()}>{root ? `📁 ${root.name}` : "Choose folder…"}</button>
            <input className="sp-input small" placeholder="Include: *.sql;*.ps1" value={search.query.include ?? ""} onChange={(e) => setQ({ include: e.target.value })} />
            <input className="sp-input small" placeholder="Exclude: **/bin/**" value={search.query.exclude ?? ""} onChange={(e) => setQ({ exclude: e.target.value })} />
          </>
        )}
        {search.running ? <button className="sp-btn small" onClick={() => c.cancelSearch()}>Cancel</button> : <button className="sp-btn small primary" onClick={() => void c.runSearch()}>Find All</button>}
      </div>
      {search.scope === "folder" && (
        <div className="sp-row">
          <input className="sp-input" placeholder="Replace with" value={search.replacement} onChange={(e) => c.store.setState((s) => ({ search: { ...s.search, replacement: e.target.value } }))} aria-label="Replace in files" />
          <button className="sp-btn small" disabled={!search.query.pattern || !root || search.running} onClick={() => void c.previewReplaceInFiles()}>Replace in Files… (preview)</button>
        </div>
      )}
      {search.preview && <ReplacePreviewDialog />}
    </div>
  );
}

/** Mandatory preview before multi-file replace (spec §4.2): per-file counts and a diff. */
function ReplacePreviewDialog() {
  const c = useController();
  const preview = useApp((s) => s.search.preview)!;
  const [checked, setChecked] = useState<Set<string>>(() => new Set(preview.files.map((f) => f.file.id)));
  const [current, setCurrent] = useState(preview.files[0]?.file.id ?? null);
  const [busy, setBusy] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const file = preview.files.find((f) => f.file.id === current);
  useEffect(() => {
    if (!host.current || !file) return;
    const m = c.monaco;
    const lang = c.monaco.languages.getLanguages().find((l) => l.extensions?.some((e) => file.file.name.toLowerCase().endsWith(e)))?.id ?? "plaintext";
    const a = m.editor.createModel(file.before, lang);
    const b = m.editor.createModel(file.after, lang);
    const ed = m.editor.createDiffEditor(host.current, { automaticLayout: true, readOnly: true, originalEditable: false, renderSideBySide: true, minimap: { enabled: false }, hideUnchangedRegions: { enabled: true } });
    ed.setModel({ original: a, modified: b });
    return () => { ed.setModel(null); ed.dispose(); a.dispose(); b.dispose(); };
  }, [c, file]);
  const total = useMemo(() => preview.files.filter((f) => checked.has(f.file.id)).reduce((n, f) => n + f.count, 0), [preview, checked]);
  const close = () => c.store.setState((s) => ({ search: { ...s.search, preview: undefined } }));
  return (
    <div className="sp-overlay">
      <div className="sp-dialog wide" role="dialog" aria-label="Replace preview">
        <h2>Replace in Files — preview</h2>
        <p className="sp-dialog-msg">{preview.totalReplacements.toLocaleString()} replacement(s) in {preview.files.length} file(s). Review, uncheck files to skip, then apply.</p>
        <div className="sp-replace-preview">
          <ul className="sp-list files">
            {preview.files.map((f) => (
              <li key={f.file.id} className={f.file.id === current ? "sel" : ""} onClick={() => setCurrent(f.file.id)}>
                <input type="checkbox" checked={checked.has(f.file.id)} onClick={(e) => e.stopPropagation()} onChange={(e) => setChecked((s) => { const n = new Set(s); if (e.target.checked) n.add(f.file.id); else n.delete(f.file.id); return n; })} />
                <span>{f.file.name}</span>
                <span className="badge">{f.count}</span>
                <span className="muted small">{f.file.path}</span>
              </li>
            ))}
          </ul>
          <div className="sp-replace-diff" ref={host} />
        </div>
        <div className="sp-dialog-buttons">
          <span className="muted">{total.toLocaleString()} replacement(s) selected</span>
          <button className="sp-btn primary" disabled={busy || checked.size === 0} onClick={async () => { setBusy(true); try { await c.applyReplaceInFiles([...checked]); } finally { setBusy(false); } }}>Replace in {checked.size} file(s)</button>
          <button className="sp-btn" onClick={close}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

/** Replace All in all open tabs (spec §4.2): one undoable edit per tab, count per tab. */
export function ReplaceInTabsForm() {
  const c = useController();
  const search = useApp((s) => s.search);
  const [result, setResult] = useState<{ tabId: string; title: string; count: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const setQ = (p: Partial<SearchQuery>) => c.store.setState((s) => ({ search: { ...s.search, query: { ...s.search.query, ...p } } }));
  const run = () => {
    setError(null);
    try { setResult(c.replaceInAllTabs(search.replacement)); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="sp-fif">
      <div className="sp-row">
        <input className="sp-input" placeholder="Find" value={search.query.pattern} onChange={(e) => setQ({ pattern: e.target.value })} />
        <QueryOptions q={search.query} onChange={setQ} />
      </div>
      <div className="sp-row">
        <input className="sp-input" placeholder="Replace with" value={search.replacement} onChange={(e) => c.store.setState((s) => ({ search: { ...s.search, replacement: e.target.value } }))} onKeyDown={(e) => { if (e.key === "Enter") run(); }} />
        <button className="sp-btn small primary" disabled={!search.query.pattern} onClick={run}>Replace All in All Open Tabs</button>
      </div>
      {error && <div className="error">{error}</div>}
      {result && (
        <ul className="sp-list">
          {result.map((r) => <li key={r.tabId} onClick={() => c.activate(r.tabId)}><span>{r.title}</span><span className="badge">{r.count}</span></li>)}
          <li className="muted">Total: {result.reduce((n, r) => n + r.count, 0)} replacement(s). Each tab can be undone with Ctrl+Z.</li>
        </ul>
      )}
    </div>
  );
}
