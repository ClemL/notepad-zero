import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { GridClient } from "../../grid/client";
import type { Cell, CellInfo, ColumnStats, EditResult, LoadRequest, LoadResult } from "../../grid/protocol";
import { useApp, useController } from "../hooks";
import type { Tab } from "../../session/store";
import { shownLayout } from "../../settings/layout";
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
  /** CSV write-back: present when cells may be edited. */
  edit?: GridEditing;
  /** Shows the selected column's total, average and empty cells under the grid. */
  summary?: boolean;
}

export interface GridEditing {
  /** Applies the worker's line operations to the text buffer; false means the grid must reload. */
  apply(result: EditResult): boolean;
  undo(redo?: boolean): void;
  /** Adding rows needs every record loaded (no row cap), so the new line lands at the end of the file. */
  canAddRow: boolean;
  /** Column names can be renamed only when the first record is a header row. */
  canRename: boolean;
}

type Editing = { r: number; c: number; value: string; original: string };

/**
 * Virtualized grid over a GridClient (worker-held data): sort, per-column filter, quick filter, resize,
 * range selection, copy as TSV (Excel-friendly), export view as CSV, column stats on header click.
 */
export function DataGrid({ client, info, generation, onCellInfo, onDrill, exportName, toolbar, footer, edit, summary }: DataGridProps) {
  const c = useController();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [rowCount, setRowCount] = useState(info.rowCount);
  const [columns, setColumns] = useState<string[]>(info.columns);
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
  /** -1 until columns are auto-sized for the current fresh load. */
  const sized = useRef(-1);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [renaming, setRenaming] = useState<{ c: number; value: string } | null>(null);
  const renamingRef = useRef<{ c: number; value: string } | null>(null);
  renamingRef.current = renaming;
  const editingRef = useRef<Editing | null>(null);
  editingRef.current = editing;

  useEffect(() => {
    setRowCount(info.rowCount);
    setColumns(info.columns);
    setStats(null); setEditing(null); setRenaming(null);
    cache.current.clear(); loading.current.clear();
    setViewGen((g) => g + 1);
    if (info.viewKept) {
      // Same columns after a text change (undo, typing, tail): keep sort, filters, widths; clamp the selection.
      const last = info.rowCount - 1;
      setSel((s) => (s && last >= 0 ? { ...s, r0: Math.min(s.r0, last), r1: Math.min(s.r1, last) } : null));
      return;
    }
    setWidths(info.columns.map((h) => clampW(h.length * 8 + 40)));
    sized.current = -1;
    setSort(null); setFilters({}); setQuick(""); setSel(null);
  }, [info, generation]);

  // Auto-size columns from the first block once per fresh load.
  useEffect(() => {
    if (sized.current !== -1) return;
    const first = cache.current.get(0);
    if (!first) return;
    sized.current = Math.max(1, generation);
    setWidths(columns.map((h, ci) => {
      let max = h.length;
      for (const r of first.slice(0, 100)) max = Math.max(max, String(r[ci] ?? "").length);
      return clampW(max * 7.5 + 24);
    }));
  });

  /**
   * Drops the rows on screen. Called as soon as a sort or filter is sent, not when it returns: the worker answers in
   * order, so a click on a row still drawn in the old order would be resolved against the new one.
   */
  const invalidateRows = () => { cache.current.clear(); loading.current.clear(); setViewGen((g) => g + 1); };

  // Filters → worker (debounced).
  useEffect(() => {
    const t = setTimeout(() => {
      invalidateRows();
      void client.filter(filters, quick).then((n) => { setRowCount(n); invalidateRows(); });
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
  const summaryCol = summary && sel ? sel.c1 : -1;
  const [columnSummary, setColumnSummary] = useState<ColumnStats | null>(null);
  useEffect(() => {
    if (summaryCol < 0) { setColumnSummary(null); return; }
    let cancelled = false;
    void client.stats(summaryCol).then((s) => { if (!cancelled) setColumnSummary(s); }).catch(() => {});
    return () => { cancelled = true; };
  }, [client, summaryCol, viewGen]);

  const viewGenRef = useRef(viewGen);
  viewGenRef.current = viewGen;

  const totalWidth = ROWNUM_W + widths.reduce((a, b) => a + b, 0);
  const offsets = useMemo(() => { const o: number[] = []; let x = ROWNUM_W; for (const w of widths) { o.push(x); x += w; } return o; }, [widths]);

  const toggleSort = async (col: number) => {
    const next = !sort || sort.col !== col ? { col, dir: "asc" as const } : sort.dir === "asc" ? { col, dir: "desc" as const } : null;
    setSort(next);
    invalidateRows();
    const n = await client.sort(col, next?.dir ?? null);
    setRowCount(n); invalidateRows();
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

  // ------------------------------------------------------------ editing (CSV write-back)
  const refreshAfterEdit = (res: EditResult): boolean => {
    if (!edit?.apply(res)) return false;
    cache.current.clear(); loading.current.clear();
    setRowCount(res.rowCount); setViewGen((g) => g + 1);
    return true;
  };

  const writeCells = async (cells: { row: number; column: number; value: string }[]) => {
    if (!edit || !cells.length) return;
    refreshAfterEdit(await client.editCells(cells));
  };

  const cellText = (r: number, ci: number): string => {
    const v = cache.current.get(Math.floor(r / BLOCK))?.[r % BLOCK]?.[ci];
    return v === null || v === undefined ? "" : String(v);
  };

  const beginEdit = (r: number, ci: number, initial?: string) => {
    if (!edit || r < 0 || r >= rowCount) return;
    const original = cellText(r, ci);
    setEditing({ r, c: ci, value: initial ?? original, original });
  };

  /** Commits the open editor (if any) and optionally moves the selection. */
  const commitEdit = async (move?: [number, number]) => {
    const ed = editingRef.current;
    if (!ed) return;
    editingRef.current = null;
    setEditing(null);
    if (ed.value !== ed.original) await writeCells([{ row: ed.r, column: ed.c, value: ed.value }]);
    if (move) {
      const r = Math.max(0, Math.min(rowCount - 1, ed.r + move[0]));
      const ci = Math.max(0, Math.min(columns.length - 1, ed.c + move[1]));
      selectCell(r, ci, false);
      virt.scrollToIndex(r, { align: "auto" });
    }
    scrollRef.current?.focus();
  };

  const commitRename = async () => {
    const rn = renamingRef.current;
    if (!rn) return;
    renamingRef.current = null;
    setRenaming(null);
    if (!edit || rn.value === columns[rn.c]) return;
    const res = await client.renameColumn(rn.c, rn.value);
    if (edit.apply(res) && res.columns) setColumns(res.columns);
    scrollRef.current?.focus();
  };

  const cancelEdit = () => { setEditing(null); scrollRef.current?.focus(); };

  const selRows = (): number[] => {
    if (!sel) return [];
    const out: number[] = [];
    for (let r = Math.min(sel.r0, sel.r1); r <= Math.max(sel.r0, sel.r1); r++) out.push(r);
    return out;
  };

  const clearSelection = async () => {
    if (!sel) return;
    const cells: { row: number; column: number; value: string }[] = [];
    for (const r of selRows()) for (let ci = Math.min(sel.c0, sel.c1); ci <= Math.max(sel.c0, sel.c1); ci++) cells.push({ row: r, column: ci, value: "" });
    await writeCells(cells);
  };

  const addRow = async () => {
    if (!edit?.canAddRow) return;
    const res = await client.addRow();
    if (!refreshAfterEdit(res)) return;
    if (res.viewRow !== undefined) {
      const r = res.viewRow;
      setTimeout(() => { virt.scrollToIndex(r, { align: "auto" }); selectCell(r, 0, false); }, 0);
    }
  };

  const deleteRows = async () => {
    const rows = selRows();
    if (!edit || !rows.length) return;
    if (refreshAfterEdit(await client.deleteRows(rows))) setSel(null);
  };

  const onPaste = (e: React.ClipboardEvent) => {
    if (!edit || !sel || editingRef.current) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    const grid = text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").map((l) => l.split("\t"));
    const top = Math.min(sel.r0, sel.r1), left = Math.min(sel.c0, sel.c1);
    const cells: { row: number; column: number; value: string }[] = [];
    if (grid.length === 1 && grid[0].length === 1) {
      // One value into a range fills the range (as in Excel).
      for (const r of selRows()) for (let ci = left; ci <= Math.max(sel.c0, sel.c1); ci++) cells.push({ row: r, column: ci, value: grid[0][0] });
    } else {
      let dropped = 0;
      grid.forEach((line, dr) => line.forEach((v, dc) => {
        const r = top + dr, ci = left + dc;
        if (r < rowCount && ci < columns.length) cells.push({ row: r, column: ci, value: v });
        else dropped++;
      }));
      if (dropped) c.toast(`${dropped.toLocaleString()} pasted value(s) fell outside the grid and were skipped.`);
    }
    void writeCells(cells);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return; // keys typed in the cell editor or a filter box
    const ctrl = e.ctrlKey || e.metaKey;
    if (edit && ctrl && e.key.toLowerCase() === "z") { e.preventDefault(); edit.undo(e.shiftKey); return; }
    if (edit && ctrl && e.key.toLowerCase() === "y") { e.preventDefault(); edit.undo(true); return; }
    if (edit && sel && !ctrl && !e.altKey) {
      if (e.key === "F2" || e.key === "Enter") { e.preventDefault(); beginEdit(sel.r1, sel.c1); return; }
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); void clearSelection(); return; }
      if (e.key.length === 1) { e.preventDefault(); beginEdit(sel.r1, sel.c1, e.key); return; }
    }
    if (ctrl && e.key.toLowerCase() === "c") { e.preventDefault(); void copy(e.shiftKey); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") { e.preventDefault(); setSel({ r0: 0, c0: 0, r1: rowCount - 1, c1: columns.length - 1 }); return; }
    if (!sel) return;
    const mv: Record<string, [number, number]> = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageDown: [20, 0], PageUp: [-20, 0] };
    const d = mv[e.key];
    if (!d) return;
    e.preventDefault();
    const r = Math.max(0, Math.min(rowCount - 1, (e.shiftKey ? sel.r1 : sel.r0) + d[0]));
    const ci = Math.max(0, Math.min(columns.length - 1, (e.shiftKey ? sel.c1 : sel.c0) + d[1]));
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
        {edit && (
          <span className="sp-status-group" role="group" aria-label="Edit rows">
            <button className="sp-btn small" disabled={!edit.canAddRow} onClick={() => void addRow()} title={edit.canAddRow ? "Append an empty row" : "Load all rows first"}>+ Row</button>
            <button className="sp-btn small" disabled={!sel} onClick={() => void deleteRows()}>Delete row(s)</button>
            <button className="sp-btn small" onClick={() => edit.undo(false)} title="Ctrl+Z">Undo</button>
            <button className="sp-btn small" onClick={() => edit.undo(true)} title="Ctrl+Y">Redo</button>
          </span>
        )}
      </div>
      <div className="sp-grid" ref={scrollRef} tabIndex={0} onKeyDown={onKey} onPaste={onPaste} role="grid" aria-rowcount={rowCount} aria-colcount={columns.length} aria-readonly={!edit}>
        <div style={{ height: virt.getTotalSize() + headerH, width: totalWidth, position: "relative" }}>
          <div className="sp-grid-header" style={{ width: totalWidth, height: headerH }}>
            <div className="sp-grid-hcell rownum" style={{ width: ROWNUM_W, left: 0 }}>#</div>
            {columns.map((col, ci) => (
              <div key={ci} className="sp-grid-hcell" style={{ width: widths[ci], left: offsets[ci] }} role="columnheader" title={col}>
                {renaming?.c === ci ? (
                  <input
                    className="sp-grid-rename"
                    aria-label="Column name"
                    autoFocus
                    value={renaming.value}
                    onChange={(e) => { const value = e.target.value; setRenaming((r) => (r ? { ...r, value } : r)); }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") { e.preventDefault(); void commitRename(); }
                      else if (e.key === "Escape") { e.preventDefault(); setRenaming(null); scrollRef.current?.focus(); }
                    }}
                    onBlur={() => void commitRename()}
                  />
                ) : (
                  <button className="sp-grid-hlabel" onClick={() => void toggleSort(ci)}>
                    <span className="name">{col}</span>
                    {sort?.col === ci && <span className="sort">{sort.dir === "asc" ? "▲" : "▼"}</span>}
                  </button>
                )}
                {edit?.canRename && renaming?.c !== ci && (
                  <button className="sp-grid-rename-btn" title="Rename column" aria-label={`Rename column ${col}`} onClick={() => setRenaming({ c: ci, value: col })}>✎</button>
                )}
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
                {columns.map((_, ci) => {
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
                      onDoubleClick={() => {
                        if (onDrill) void client.cellInfo(vi.index, ci).then((ci2) => { if (ci2.drillable) onDrill(ci2); });
                        else if (edit) beginEdit(vi.index, ci);
                      }}
                      title={row ? String(v ?? "") : ""}
                    >
                      {row ? (v === null || v === undefined ? "" : String(v)) : "…"}
                    </div>
                  );
                })}
              </div>
            );
          })}
          {editing && (
            <input
              className="sp-grid-editor"
              aria-label="Edit cell"
              autoFocus
              value={editing.value}
              style={{ top: editing.r * ROW_H + headerH, left: offsets[editing.c], width: Math.max(widths[editing.c], 120), height: ROW_H }}
              onChange={(e) => { const value = e.target.value; setEditing((ed) => (ed ? { ...ed, value } : ed)); }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Enter") { e.preventDefault(); void commitEdit([e.shiftKey ? -1 : 1, 0]); }
                else if (e.key === "Tab") { e.preventDefault(); void commitEdit([0, e.shiftKey ? -1 : 1]); }
                else if (e.key === "Escape") { e.preventDefault(); cancelEdit(); }
              }}
              onBlur={() => void commitEdit()}
              onMouseDown={(e) => e.stopPropagation()}
            />
          )}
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
      {sel && columnSummary && (
        <dl className="sp-grid-summary" aria-label="Selected column">
          <div><dt>Selected</dt><dd className="name">{columnSummary.column}, row {(sel.r1 + 1).toLocaleString()}</dd></div>
          {columnSummary.sum !== undefined && <div><dt>Column total</dt><dd>{columnSummary.sum.toLocaleString(undefined, { maximumFractionDigits: 4 })}</dd></div>}
          {columnSummary.mean !== undefined && <div><dt>Average</dt><dd>{columnSummary.mean.toLocaleString(undefined, { maximumFractionDigits: 2 })}</dd></div>}
          <div><dt>Distinct</dt><dd>{columnSummary.distinct.toLocaleString()}</dd></div>
          <div><dt>Empty</dt><dd>{columnSummary.nulls.toLocaleString()}</dd></div>
        </dl>
      )}
      <div className="sp-grid-footer">
        <span>{rowCount.toLocaleString()} of {info.totalRows.toLocaleString()} rows · {columns.length} columns</span>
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
  const c = useController();
  const settings = useApp((s) => s.settings.grid);
  /** Model version the worker's rows and line spans match; -1 = unknown (no editing until the next load). */
  const synced = useRef(-1);
  /** True while the grid's own edit is being applied to the model. */
  const applying = useRef(false);
  /** Load options of the data the worker holds; a text change alone can be the grid's own edit. */
  const loadedKey = useRef("");
  const [reloadTick, setReloadTick] = useState(0);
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

  const optsKey = JSON.stringify([kind, delimiter, header, flatten, path, isLines, loadAll, settings.previewRowCap, tab.language, reloadTick]);

  // Any change to the buffer that the grid did not make itself (typing, undo, redo) invalidates the worker's copy at
  // once, and schedules a reload. The debounced `text` alone is not enough: an undo right after a grid edit can land
  // inside the debounce window and leave the delivered text equal to what the grid loaded before its edit.
  const [externalTick, setExternalTick] = useState(0);
  useEffect(() => {
    const model = c.models.get(tab.id);
    if (!model || kind !== "csv") return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const sub = model.onDidChangeContent(() => {
      if (applying.current) return;
      synced.current = -1;
      if (t) clearTimeout(t);
      t = setTimeout(() => setExternalTick((x) => x + 1), 60);
    });
    return () => { sub.dispose(); if (t) clearTimeout(t); };
  }, [c, tab.id, kind]);

  useEffect(() => {
    const model = c.models.get(tab.id);
    // Load what the buffer holds now (the `text` prop may lag behind by its debounce).
    const src = model ? c.getText(tab.id) : text;
    const version = model ? model.getAlternativeVersionId() : -1;
    // The grid's own edit: the worker already holds this text, so keep sort, filters and scroll position.
    if (kind === "csv" && model && optsKey === loadedKey.current && (applying.current || version === synced.current)) return;
    // Only the text changed (typing, undo, tail): ask the worker to keep the current sort and filters.
    const keepView = optsKey === loadedKey.current;
    loadedKey.current = optsKey;
    let cancelled = false;
    synced.current = -1;
    setBusy(true);
    const cap = loadAll ? undefined : settings.previewRowCap;
    const req: LoadRequest = kind === "csv"
      ? { kind: "csv", text: src, delimiter: delimiter || (tab.language === "tsv" ? "\t" : src.length < 4_000_000 ? sniffDelimiter(src) : ""), header, rowCap: cap, keepView }
      : { kind: "json", text: src, flatten, path, lines: isLines, rowCap: cap, keepView };
    const start = performance.now();
    void client.load(req).then((r) => {
      if (cancelled) return;
      // Editable only if the buffer did not change while the worker parsed it (a change schedules another load).
      synced.current = kind === "csv" && model && model.getAlternativeVersionId() === version ? version : -1;
      setInfo(r); setGen((g) => g + 1); setBusy(false); setCell(null);
      if (import.meta.env?.DEV) console.debug(`grid load ${Math.round(performance.now() - start)} ms, ${r.totalRows} rows`);
    }).catch((e: Error) => { if (!cancelled) { setInfo({ columns: [], rowCount: 0, totalRows: 0, truncated: false, error: e.message }); setBusy(false); } });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, text, optsKey, externalTick]);

  const both = tab.kind === "text" && tab.viewMode === "split";
  const summary = useApp((s) => shownLayout(s) === "data");
  // Closing the grid, or showing it alone, leaves no mark behind in the text.
  useEffect(() => { if (both) return () => c.markSource(tab.id, null); }, [c, tab.id, both]);
  const onCellInfo = (ci: CellInfo | null) => {
    if (kind === "json") setCell(ci);
    if (both) c.markSource(tab.id, ci?.lines);
  };

  const reloadGrid = (why: string) => { synced.current = -1; c.toast(why); setReloadTick((t) => t + 1); };
  const canEdit = kind === "csv" && tab.kind === "text" && !tab.readOnly && !tab.tail && !!info?.editable;
  const edit: GridEditing | undefined = canEdit ? {
    canAddRow: !info?.truncated,
    canRename: header,
    apply: (res) => {
      const model = c.models.get(tab.id);
      if (!model || model.getAlternativeVersionId() !== synced.current) { reloadGrid("The text changed since the grid loaded it; the grid was reloaded. Repeat the edit."); return false; }
      applying.current = true;
      let v: number | null;
      try { v = c.applyLineOps(tab.id, res.ops); } finally { applying.current = false; }
      if (v === null) { reloadGrid("The edit could not be applied to the text; the grid was reloaded."); return false; }
      synced.current = v;
      return true;
    },
    undo: (redo) => { c.undoTab(tab.id, redo); },
  } : undefined;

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
      onCellInfo={kind === "json" || both ? onCellInfo : undefined}
      summary={summary}
      onDrill={kind === "json" ? (ci) => setPath(ci.pathParts) : undefined}
      toolbar={<>{toolbar}{busy && <span className="muted">Parsing…</span>}</>}
      edit={edit}
      footer={
        <>
          {info.truncated && (
            <span className="warn">Showing the first {info.rowCount.toLocaleString()} rows. <button className="sp-link-btn" onClick={() => setLoadAll(true)}>Load all</button></span>
          )}
          {!!info.parseErrors && <span className="warn">{info.parseErrors.toLocaleString()} parse issue(s); see Problems.</span>}
          {kind === "csv" && tab.kind === "text" && (
            canEdit
              ? <span className="sp-grid-note">Double-click, F2 or type to edit; changes go to the text (Ctrl+Z undoes).</span>
              : tab.tail ? <span className="sp-grid-note">Read-only while tail mode is on.</span>
              : info.editBlocked ? <span className="warn">{info.editBlocked}</span>
              : tab.readOnly ? <span className="sp-grid-note">Read-only.</span> : null
          )}
          {kind === "json" && cell?.path && <span className="mono">{cell.path}{cell.drillable ? "  (double-click to open)" : ""}</span>}
        </>
      }
    />
  );
}
