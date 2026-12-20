import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { GridClient } from "../../grid/client";
import type { Cell, CellInfo, ColumnStats, LoadRequest, LoadResult } from "../../grid/protocol";
import { useApp, useController } from "../hooks";
import type { Tab } from "../../session/store";
import { sniffDelimiter } from "@scratchpad/lint-web";

const ROW_H = 24;
const BLOCK = 256;
const ROWNUM_W = 64;

type Sel = { r0: number; c0: number; r1: number; c1: number };

export interface DataGridProps {
  client: GridClient;
  info: LoadResult;
  /** Changes whenever the dataset is reloaded so caches reset. */
  generation: number;
  onCellInfo?: (info: CellInfo | null) => void;
  onDrill?: (info: CellInfo) => void;
  exportName: string;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
}

/**
 * Virtualized grid over a GridClient (worker-held data): sort, per-column filter, quick filter, resize,
 * range selection, copy as TSV (Excel-friendly), export view as CSV, column stats on header click.
 */
export function DataGrid({ client, info, generation, onCellInfo, onDrill, exportName, toolbar, footer }: DataGridProps) {
  const c = useController();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [rowCount, setRowCount] = useState(info.rowCount);
  const [widths, setWidths] = useState<number[]>(() => info.columns.map((h) => clampW(h.length * 8 + 40)));
  const [sort, setSort] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);
  const [filters, setFilters] = useState<Record<number, string>>({});
  const [quick, setQuick] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [sel, setSel] = useState<Sel | null>(null);
  const [stats, setStats] = useState<{ col: number; data: ColumnStats; x: number } | null>(null);
  const [viewGen, setViewGen] = useState(0);
  const cache = useRef(new Map<number, Cell[][]>());
  const loading = useRef(new Set<number>());
  const [, force] = useState(0);
  const dragging = useRef(false);

  useEffect(() => {
    setRowCount(info.rowCount);
    setWidths(info.columns.map((h) => clampW(h.length * 8 + 40)));
    setSort(null); setFilters({}); setQuick(""); setSel(null); setStats(null);
    cache.current.clear(); loading.current.clear();
    setViewGen((g) => g + 1);
  }, [info, generation]);

  // Auto-size columns from the first block once.
  const sized = useRef(-1);
  useEffect(() => {
    if (sized.current === generation) return;
    const first = cache.current.get(0);
    if (!first) return;
    sized.current = generation;
    setWidths(info.columns.map((h, ci) => {
      let max = h.length;
      for (const r of first.slice(0, 100)) max = Math.max(max, String(r[ci] ?? "").length);
      return clampW(max * 7.5 + 24);
    }));
  });

  // Filters → worker (debounced).
  useEffect(() => {
    const t = setTimeout(() => {
      void client.filter(filters, quick).then((n) => { cache.current.clear(); loading.current.clear(); setRowCount(n); setViewGen((g) => g + 1); });
    }, 200);
    return () => clearTimeout(t);
  }, [client, filters, quick]);

  const virt = useVirtualizer({ count: rowCount, getScrollElement: () => scrollRef.current, estimateSize: () => ROW_H, overscan: 30 });
  const items = virt.getVirtualItems();

  const getRow = useCallback((r: number): Cell[] | undefined => {
    const b = Math.floor(r / BLOCK);
    const block = cache.current.get(b);
    if (block) return block[r - b * BLOCK];
    if (!loading.current.has(b)) {
      loading.current.add(b);
      const gen = viewGen;
      void client.rows(b * BLOCK, (b + 1) * BLOCK).then((rows) => {
        if (gen !== viewGenRef.current) return;
        cache.current.set(b, rows);
        loading.current.delete(b);
        force((x) => x + 1);
      });
    }
    return undefined;
  }, [client, viewGen]);
  const viewGenRef = useRef(viewGen);
  viewGenRef.current = viewGen;

  const totalWidth = ROWNUM_W + widths.reduce((a, b) => a + b, 0);
  const offsets = useMemo(() => { const o: number[] = []; let x = ROWNUM_W; for (const w of widths) { o.push(x); x += w; } return o; }, [widths]);

  const toggleSort = async (col: number) => {
    const next = !sort || sort.col !== col ? { col, dir: "asc" as const } : sort.dir === "asc" ? { col, dir: "desc" as const } : null;
    setSort(next);
    const n = await client.sort(col, next?.dir ?? null);
    cache.current.clear(); loading.current.clear(); setRowCount(n); setViewGen((g) => g + 1);
  };

  const showStats = async (col: number, x: number) => {
    const data = await client.stats(col);
    setStats({ col, data, x });
  };

  const selectCell = (r: number, ci: number, extend: boolean) => {
    const next = extend && sel ? { ...sel, r1: r, c1: ci } : { r0: r, c0: ci, r1: r, c1: ci };
    setSel(next);
    if (onCellInfo) void client.cellInfo(r, ci).then(onCellInfo);
  };

  const copy = async (withHeader = false) => {
    if (!sel) return;
    const text = await client.export("tsv", sel, withHeader);
    await navigator.clipboard.writeText(text);
    const n = (Math.abs(sel.r1 - sel.r0) + 1) * (Math.abs(sel.c1 - sel.c0) + 1);
    c.toast(`Copied ${n.toLocaleString()} cell(s) as TSV.`, "success");
  };

  const exportCsv = async () => {
    const text = await client.export("csv", undefined, true);
    // UTF-8 with BOM so Excel detects the encoding.
    const body = new TextEncoder().encode(text);
    const bytes = new Uint8Array(body.length + 3);
    bytes.set([0xef, 0xbb, 0xbf]); bytes.set(body, 3);
    const ref = await c.platform.fs.saveAs(bytes, exportName.replace(/\.[^.]+$/, "") + "_view.csv");
    if (ref) c.toast(`Exported ${rowCount.toLocaleString()} rows to ${ref.name}.`, "success");
  };

  const onKey = (e: React.KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") { e.preventDefault(); void copy(e.shiftKey); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") { e.preventDefault(); setSel({ r0: 0, c0: 0, r1: rowCount - 1, c1: info.columns.length - 1 }); return; }
    if (!sel) return;
    const mv: Record<string, [number, number]> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageDown: [20, 0], PageUp: [-20, 0] };
    const d = mv[e.key];
    if (!d) return;
    e.preventDefault();
    const r = Math.max(0, Math.min(rowCount - 1, (e.shiftKey ? sel.r1 : sel.r0) + d[0]));
    const ci = Math.max(0, Math.min(info.columns.length - 1, (e.shiftKey ? sel.c1 : sel.c0) + d[1]));
    selectCell(r, ci, e.shiftKey);
    virt.scrollToIndex(r, { align: "auto" });
  };

  const startResize = (ci: number, e: React.MouseEvent) => {
    e.preventDefault(); e.stopPropagation();
    const startX = e.clientX;
    const startW = widths[ci];
    const move = (ev: MouseEvent) => setWidths((w) => w.map((x, i) => (i === ci ? Math.max(40, startW + ev.clientX - startX) : x)));
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const inSel = (r: number, ci: number) => !!sel && r >= Math.min(sel.r0, sel.r1) && r <= Math.max(sel.r0, sel.r1) && ci >= Math.min(sel.c0, sel.c1) && ci <= Math.max(sel.c0, sel.c1);
  const headerH = showFilters ? ROW_H * 2 : ROW_H;

  return (
    <div className="sp-grid-wrap">
      <div className="sp-toolbar">
        {toolbar}
        <input className="sp-input small" placeholder="Filter all columns…" value={quick} onChange={(e) => setQuick(e.target.value)} aria-label="Quick filter" />
        <button className={`sp-btn small${showFilters ? " on" : ""}`} onClick={() => setShowFilters((v) => !v)} title="Per-column filters (prefix = for exact, ! to exclude)">Column filters</button>
        <button className="sp-btn small" disabled={!sel} onClick={() => void copy(false)} title="Ctrl+C">Copy</button>
        <button className="sp-btn small" disabled={!sel} onClick={() => void copy(true)} title="Ctrl+Shift+C">Copy with headers</button>
        <button className="sp-btn small" onClick={() => void exportCsv()}>Export view as CSV</button>
      </div>
      <div className="sp-grid" ref={scrollRef} tabIndex={0} onKeyDown={onKey} role="grid" aria-rowcount={rowCount} aria-colcount={info.columns.length}>
        <div style={{ height: virt.getTotalSize() + headerH, width: totalWidth, position: "relative" }}>
          <div className="sp-grid-header" style={{ width: totalWidth, height: headerH }}>
            <div className="sp-grid-hcell rownum" style={{ width: ROWNUM_W, left: 0 }}>#</div>
            {info.columns.map((col, ci) => (
              <div key={ci} className="sp-grid-hcell" style={{ width: widths[ci], left: offsets[ci] }} role="columnheader" title={col}>
                <button className="sp-grid-hlabel" onClick={() => void toggleSort(ci)}>
                  <span className="name">{col}</span>
                  {sort?.col === ci && <span className="sort">{sort.dir === "asc" ? "▲" : "▼"}</span>}
                </button>
                <button className="sp-grid-stats-btn" title="Column statistics" onClick={(e) => void showStats(ci, offsets[ci] - (scrollRef.current?.scrollLeft ?? 0) + (e.currentTarget.offsetLeft ?? 0))}>Σ</button>
                <span className="sp-grid-resize" onMouseDown={(e) => startResize(ci, e)} />
                {showFilters && (
                  <input
                    className="sp-grid-filter"
                    value={filters[ci] ?? ""}
                    placeholder="filter"
                    onChange={(e) => setFilters((f) => ({ ...f, [ci]: e.target.value }))}
                    onKeyDown={(e) => e.stopPropagation()}
                  />
                )}
              </div>
            ))}
          </div>
          {items.map((vi) => {
            const row = getRow(vi.index);
            return (
              <div key={vi.key} className={`sp-grid-row${vi.index % 2 ? " odd" : ""}`} style={{ transform: `translateY(${vi.start + headerH}px)`, width: totalWidth, height: ROW_H }} role="row">
                <div className="sp-grid-cell rownum" style={{ width: ROWNUM_W, left: 0 }}>{(vi.index + 1).toLocaleString()}</div>
                {info.columns.map((_, ci) => {
                  const v = row?.[ci];
                  return (
                    <div
                      key={ci}
                      role="gridcell"
                      className={`sp-grid-cell${inSel(vi.index, ci) ? " sel" : ""}${v === null || v === undefined || v === "" ? " null" : typeof v === "number" ? " num" : ""}`}
                      style={{ width: widths[ci], left: offsets[ci] }}
                      onMouseDown={(e) => { if (e.button !== 0) return; dragging.current = true; selectCell(vi.index, ci, e.shiftKey); scrollRef.current?.focus(); }}
                      onMouseEnter={(e) => { if (dragging.current && e.buttons === 1 && sel) setSel({ ...sel, r1: vi.index, c1: ci }); }}
                      onMouseUp={() => { dragging.current = false; }}
                      onDoubleClick={() => { if (onDrill) void client.cellInfo(vi.index, ci).then((ci2) => { if (ci2.drillable) onDrill(ci2); }); }}
                      title={row ? String(v ?? "") : ""}
                    >
                      {row ? (v === null || v === undefined ? "" : String(v)) : "…"}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      {stats && (
        <div className="sp-grid-stats" style={{ left: Math.max(8, stats.x) }} onMouseLeave={() => setStats(null)}>
          <div className="sp-row space"><strong>{stats.data.column}</strong><button className="sp-icon-btn" onClick={() => setStats(null)}>×</button></div>
          <table>
            <tbody>
              <tr><td>Rows</td><td>{stats.data.count.toLocaleString()}</td></tr>
              <tr><td>Nulls/empty</td><td>{stats.data.nulls.toLocaleString()}</td></tr>
              <tr><td>Distinct</td><td>{stats.data.distinct.toLocaleString()}</td></tr>
              <tr><td>Type</td><td>{stats.data.numeric ? "numeric" : "text"}</td></tr>
              <tr><td>Min</td><td>{stats.data.min ?? "—"}</td></tr>
              <tr><td>Max</td><td>{stats.data.max ?? "—"}</td></tr>
              {stats.data.sum !== undefined && <tr><td>Sum</td><td>{stats.data.sum.toLocaleString()}</td></tr>}
              {stats.data.mean !== undefined && <tr><td>Mean</td><td>{stats.data.mean.toLocaleString(undefined, { maximumFractionDigits: 4 })}</td></tr>}
            </tbody>
          </table>
          <div className="muted">Top values</div>
          <ol>{stats.data.top.map((t) => <li key={t.value}><span className="mono">{t.value.slice(0, 60)}</span> <span className="muted">({t.count.toLocaleString()})</span></li>)}</ol>
        </div>
      )}
      <div className="sp-grid-footer">
        <span>{rowCount.toLocaleString()} of {info.totalRows.toLocaleString()} rows · {info.columns.length} columns</span>
        {sel && <span className="muted">Selected {(Math.abs(sel.r1 - sel.r0) + 1).toLocaleString()} × {Math.abs(sel.c1 - sel.c0) + 1}</span>}
        {footer}
      </div>
    </div>
  );
}

function clampW(w: number): number { return Math.max(60, Math.min(420, Math.round(w))); }

const DELIMS: [string, string][] = [["", "Auto"], [",", "Comma"], [";", "Semicolon"], ["\t", "Tab"], ["|", "Pipe"]];

/** CSV/TSV and JSON/JSONL grid previews. */
export function GridView({ tab, text, kind }: { tab: Tab; text: string; kind: "csv" | "json" }) {
  const settings = useApp((s) => s.settings.grid);
  const client = useMemo(() => new GridClient(), []);
  useEffect(() => () => client.dispose(), [client]);
  const [info, setInfo] = useState<LoadResult | null>(null);
  const [gen, setGen] = useState(0);
  const [busy, setBusy] = useState(false);
  const [delimiter, setDelimiter] = useState("");
  const [header, setHeader] = useState(true);
  const [loadAll, setLoadAll] = useState(false);
  const [flatten, setFlatten] = useState(settings.flattenJson);
  const [path, setPath] = useState<(string | number)[]>([]);
  const [cell, setCell] = useState<CellInfo | null>(null);
  const isLines = tab.language === "jsonl" || /\.(jsonl|ndjson)$/i.test(tab.fileRef?.name ?? "");

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    const cap = loadAll ? undefined : settings.previewRowCap;
    const req: LoadRequest = kind === "csv"
      ? { kind: "csv", text, delimiter: delimiter || (tab.language === "tsv" ? "\t" : text.length < 4_000_000 ? sniffDelimiter(text) : ""), header, rowCap: cap }
      : { kind: "json", text, flatten, path, lines: isLines, rowCap: cap };
    const start = performance.now();
    void client.load(req).then((r) => {
      if (cancelled) return;
      setInfo(r); setGen((g) => g + 1); setBusy(false); setCell(null);
      if (import.meta.env?.DEV) console.debug(`grid load ${Math.round(performance.now() - start)} ms, ${r.totalRows} rows`);
    }).catch((e: Error) => { if (!cancelled) { setInfo({ columns: [], rowCount: 0, totalRows: 0, truncated: false, error: e.message }); setBusy(false); } });
    return () => { cancelled = true; };
  }, [client, text, kind, delimiter, header, flatten, path, isLines, loadAll, settings.previewRowCap, tab.language]);

  const toolbar = kind === "csv" ? (
    <>
      <label className="sp-field">Delimiter
        <select className="sp-select" value={delimiter} onChange={(e) => setDelimiter(e.target.value)}>
          {DELIMS.map(([v, l]) => <option key={l} value={v}>{l}{v === "" && info?.delimiter ? ` (${info.delimiter === "\t" ? "tab" : info.delimiter})` : ""}</option>)}
        </select>
      </label>
      <label className="sp-check"><input type="checkbox" checked={header} onChange={(e) => setHeader(e.target.checked)} /> Header row</label>
    </>
  ) : (
    <>
      <label className="sp-check"><input type="checkbox" checked={flatten} onChange={(e) => setFlatten(e.target.checked)} /> Flatten nested (a.b.c)</label>
      <nav className="sp-breadcrumb" aria-label="JSON path">
        <button onClick={() => setPath([])}>$</button>
        {path.map((p, i) => (
          <button key={i} onClick={() => setPath(path.slice(0, i + 1))}>{typeof p === "number" ? `[${p}]` : `.${p}`}</button>
        ))}
      </nav>
    </>
  );

  if (!info) return <div className="sp-empty">{busy ? "Parsing…" : ""}</div>;
  if (info.error) return <div className="sp-empty error">{info.error}</div>;
  return (
    <DataGrid
      client={client}
      info={info}
      generation={gen}
      exportName={tab.fileRef?.name ?? tab.title}
      onCellInfo={kind === "json" ? setCell : undefined}
      onDrill={kind === "json" ? (ci) => setPath(ci.pathParts) : undefined}
      toolbar={<>{toolbar}{busy && <span className="muted">Parsing…</span>}</>}
      footer={
        <>
          {info.truncated && (
            <span className="warn">Showing the first {info.rowCount.toLocaleString()} rows. <button className="sp-link-btn" onClick={() => setLoadAll(true)}>Load all</button></span>
          )}
          {!!info.parseErrors && <span className="warn">{info.parseErrors.toLocaleString()} parse issue(s); see Problems.</span>}
          {kind === "json" && cell?.path && <span className="mono">{cell.path}{cell.drillable ? "  (double-click to open)" : ""}</span>}
        </>
      }
    />
  );
}
