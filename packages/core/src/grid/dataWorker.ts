/// <reference lib="webworker" />
import Papa from "papaparse";
import type { Cell, CellInfo, ColumnStats, EditResult, LoadRequest, LoadResult, Request } from "./protocol";
import { CsvDocument, type LineOp } from "./csvEdit";
import { jsonLine } from "./jsonLine";

/**
 * Grid data worker (spec §4.5): parses CSV (PapaParse) / JSON / JSONL off the UI thread and keeps the
 * dataset here. The UI requests only the visible window of rows, so a 50 MB file never crosses the
 * thread boundary as a whole and the UI stays responsive.
 */

let columns: string[] = [];
let rows: Cell[][] = [];
/** Raw JSON values per row/column for drill-down and path breadcrumbs. */
let raw: unknown[] | null = null;
let rawKeys: string[][] | null = null; // per column: key path within a record
let jsonMode: LoadResult["mode"];
let basePath: (string | number)[] = [];
let view: number[] = []; // view row -> source row
let sortState: { column: number; dir: "asc" | "desc" } | null = null;
let filterState: { filters: Record<number, string>; quick: string } = { filters: {}, quick: "" };
/** CSV write-back table; null when the dataset is not an editable CSV. */
let csvDoc: CsvDocument | null = null;
/** JSON source, kept to find the line a cell comes from. */
let jsonText = "";
/** JSON Lines: the 1-based line of each record; null for a JSON document. */
let recordLines: number[] | null = null;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function display(v: unknown): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") return JSON.stringify(v);
  return v as Cell;
}

function flattenInto(obj: unknown, prefix: string, out: Map<string, unknown>, depth: number): void {
  if (obj !== null && typeof obj === "object" && !Array.isArray(obj) && depth < 8) {
    const entries = Object.entries(obj as Record<string, unknown>);
    if (entries.length === 0 && prefix) out.set(prefix, obj);
    for (const [k, v] of entries) flattenInto(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  } else out.set(prefix, obj);
}

function getAt(root: unknown, path: (string | number)[]): unknown {
  let cur = root;
  for (const p of path) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[p];
  }
  return cur;
}

function loadJson(req: Extract<LoadRequest, { kind: "json" }>): LoadResult {
  let root: unknown;
  jsonText = req.text;
  recordLines = req.lines ? [] : null;
  if (req.lines) {
    root = [];
    const lines = req.text.split("\n");
    let errors = 0;
    for (const [n, l] of lines.entries()) {
      if (!l.trim()) continue;
      try { (root as unknown[]).push(JSON.parse(l)); recordLines!.push(n + 1); } catch { errors++; }
      if (req.rowCap && (root as unknown[]).length >= req.rowCap) break;
    }
    if (errors) { const r = buildJson(root, req); r.parseErrors = errors; return r; }
  } else {
    try { root = JSON.parse(req.text); }
    catch (e) { return { columns: [], rowCount: 0, totalRows: 0, truncated: false, error: `Invalid JSON: ${(e as Error).message}` }; }
  }
  return buildJson(root, req);
}

function buildJson(root: unknown, req: Extract<LoadRequest, { kind: "json" }>): LoadResult {
  basePath = req.path;
  const target = getAt(root, req.path);
  rows = []; raw = []; rawKeys = [];
  if (Array.isArray(target)) {
    const cap = req.rowCap ?? Infinity;
    const items = target.length > cap ? target.slice(0, cap) : target;
    const isRecords = items.some((x) => x !== null && typeof x === "object" && !Array.isArray(x));
    if (isRecords) {
      jsonMode = "rows";
      const colIndex = new Map<string, number>();
      const maps: Map<string, unknown>[] = [];
      for (const item of items) {
        const m = new Map<string, unknown>();
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          if (req.flatten) flattenInto(item, "", m, 0);
          else for (const [k, v] of Object.entries(item as Record<string, unknown>)) m.set(k, v);
        } else m.set("(value)", item);
        for (const k of m.keys()) if (!colIndex.has(k)) colIndex.set(k, colIndex.size);
        maps.push(m);
      }
      columns = [...colIndex.keys()];
      rawKeys = columns.map((c) => (req.flatten ? c.split(".") : [c]));
      raw = items;
      rows = maps.map((m) => columns.map((c) => display(m.get(c))));
    } else {
      jsonMode = "values";
      columns = ["value"];
      raw = items;
      rawKeys = [[]];
      rows = items.map((v) => [display(v)]);
    }
    return finish(target.length > items.length, target.length);
  }
  if (target !== null && typeof target === "object") {
    jsonMode = "kv";
    const entries = Object.entries(target as Record<string, unknown>);
    columns = ["key", "value"];
    raw = entries.map(([, v]) => v);
    rawKeys = [[], []];
    rows = entries.map(([k, v]) => [k, display(v)]);
    return finish(false, rows.length, entries.map(([k]) => k));
  }
  jsonMode = "values";
  columns = ["value"];
  raw = [target];
  rawKeys = [[]];
  rows = [[display(target)]];
  return finish(false, 1);
}

let kvKeys: string[] | null = null;

function finish(truncated: boolean, totalRows: number, keys?: string[]): LoadResult {
  kvKeys = keys ?? null;
  sortState = null;
  filterState = { filters: {}, quick: "" };
  view = rows.map((_, i) => i);
  return { columns, rowCount: view.length, totalRows, truncated, mode: jsonMode, path: basePath };
}

function loadCsv(req: Extract<LoadRequest, { kind: "csv" }>): LoadResult {
  raw = null; rawKeys = null; jsonMode = undefined; basePath = []; csvDoc = null; jsonText = ""; recordLines = null;
  const res = Papa.parse<string[]>(req.text, {
    delimiter: req.delimiter || "",
    skipEmptyLines: "greedy",
    preview: req.rowCap ? req.rowCap + (req.header ? 1 : 0) : 0,
  });
  let data = res.data;
  const delimiter = res.meta.delimiter;
  if (req.header && data.length) {
    const head = data[0];
    const seen = new Map<string, number>();
    columns = head.map((h, i) => {
      const name = (h ?? "").trim() || `Column ${i + 1}`;
      const n = seen.get(name) ?? 0;
      seen.set(name, n + 1);
      return n ? `${name} (${n + 1})` : name;
    });
    data = data.slice(1);
  } else {
    const width = data.reduce((m, r) => Math.max(m, r.length), 0);
    columns = Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  }
  const width = Math.max(columns.length, data.reduce((m, r) => Math.max(m, r.length), 0));
  while (columns.length < width) columns.push(`Column ${columns.length + 1}`);
  rows = data as Cell[][];
  const truncated = !!req.rowCap && res.meta.truncated;
  const r = finish(truncated, rows.length);
  r.delimiter = delimiter;
  r.parseErrors = res.errors.length;
  // Editing needs an exact map from rows to text lines. Refuse when the scanner and PapaParse disagree
  // (malformed quoting) rather than risk writing to the wrong line.
  const doc = CsvDocument.parse(req.text, delimiter, req.header, req.rowCap ?? Infinity);
  if (res.errors.some((e) => e.type === "Quotes")) r.editBlocked = "Editing is off: the file has unbalanced quotes.";
  else if (doc.records.length !== rows.length) r.editBlocked = "Editing is off: rows could not be matched to lines.";
  else { csvDoc = doc; r.editable = true; }
  return r;
}

function requireDoc(): CsvDocument {
  if (!csvDoc) throw new Error("This grid is not editable.");
  return csvDoc;
}

function editCells(cells: { row: number; column: number; value: string }[]): EditResult {
  const doc = requireDoc();
  const byRow = new Map<number, Map<number, string>>();
  for (const cell of cells) {
    const src = view[cell.row];
    if (src === undefined) continue;
    const m = byRow.get(src) ?? new Map<number, string>();
    m.set(cell.column, cell.value);
    byRow.set(src, m);
  }
  const ops: LineOp[] = [];
  for (const [src, changes] of byRow) {
    ops.push(doc.editRow(src, changes));
    const row = rows[src];
    for (const [col, v] of changes) {
      while (row.length <= col) row.push("");
      row[col] = v;
    }
  }
  return { ops, rowCount: view.length };
}

function renameColumn(column: number, name: string): EditResult {
  const doc = requireDoc();
  const op = doc.renameColumn(column, name);
  columns = columns.map((c, i) => (i === column ? name : c));
  return { ops: [op], rowCount: view.length, columns };
}

function addRow(): EditResult {
  const doc = requireDoc();
  const values = columns.map(() => "");
  const op = doc.addRow(values);
  rows.push(values);
  const n = applyView();
  return { ops: [op], rowCount: n, viewRow: view.indexOf(rows.length - 1) };
}

function deleteRows(viewRows: number[]): EditResult {
  const doc = requireDoc();
  const srcs = [...new Set(viewRows.map((v) => view[v]).filter((x) => x !== undefined))];
  const ops = doc.deleteRows(srcs);
  for (const s of [...srcs].sort((a, b) => b - a)) rows.splice(s, 1);
  return { ops, rowCount: applyView() };
}

function sameColumns(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((c, i) => c === b[i]);
}

function isNullish(v: Cell): boolean { return v === null || v === ""; }

function applyView(): number {
  const { filters, quick } = filterState;
  const fs = Object.entries(filters).filter(([, v]) => v.trim()).map(([c, v]) => [Number(c), v.toLowerCase()] as const);
  const q = quick.trim().toLowerCase();
  let idx = rows.map((_, i) => i);
  if (fs.length || q) {
    idx = idx.filter((i) => {
      const r = rows[i];
      for (const [c, needle] of fs) {
        const v = String(r[c] ?? "").toLowerCase();
        if (needle.startsWith("=")) { if (v !== needle.slice(1)) return false; }
        else if (needle.startsWith("!")) { if (v.includes(needle.slice(1))) return false; }
        else if (!v.includes(needle)) return false;
      }
      if (q) {
        for (const cell of r) if (cell !== null && String(cell).toLowerCase().includes(q)) return true;
        return false;
      }
      return true;
    });
  }
  if (sortState) {
    const { column, dir } = sortState;
    const sign = dir === "asc" ? 1 : -1;
    const numeric = idx.every((i) => { const v = rows[i][column]; return isNullish(v) || typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))); });
    idx.sort((a, b) => {
      const va = rows[a][column];
      const vb = rows[b][column];
      if (isNullish(va) && isNullish(vb)) return a - b;
      if (isNullish(va)) return 1; // nulls last
      if (isNullish(vb)) return -1;
      const c = numeric ? Number(va) - Number(vb) : collator.compare(String(va), String(vb));
      return c * sign || a - b;
    });
  }
  view = idx;
  return view.length;
}

function stats(column: number): ColumnStats {
  let nulls = 0;
  let numeric = true;
  let min: number | string | undefined;
  let max: number | string | undefined;
  let sum = 0;
  let nNum = 0;
  const counts = new Map<string, number>();
  for (const i of view) {
    const v = rows[i][column];
    if (isNullish(v)) { nulls++; continue; }
    const s = String(v);
    counts.set(s, (counts.get(s) ?? 0) + 1);
    const n = typeof v === "number" ? v : Number(s);
    if (numeric && !Number.isNaN(n) && s.trim() !== "") {
      nNum++; sum += n;
      if (min === undefined || n < (min as number)) min = n;
      if (max === undefined || n > (max as number)) max = n;
    } else numeric = false;
  }
  if (!numeric) {
    min = undefined; max = undefined;
    for (const s of counts.keys()) {
      if (min === undefined || collator.compare(s, min as string) < 0) min = s;
      if (max === undefined || collator.compare(s, max as string) > 0) max = s;
    }
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value, count]) => ({ value, count }));
  return {
    column: columns[column], count: view.length, nulls, distinct: counts.size, numeric: numeric && nNum > 0,
    min: min === undefined ? undefined : String(min), max: max === undefined ? undefined : String(max),
    sum: numeric && nNum ? sum : undefined, mean: numeric && nNum ? sum / nNum : undefined, top,
  };
}

function csvField(v: Cell, delim: string): string {
  const s = v === null ? "" : String(v);
  return s.includes(delim) || s.includes('"') || s.includes("\n") || s.includes("\r") ? `"${s.replace(/"/g, '""')}"` : s;
}

function exportData(format: "csv" | "tsv", range: { r0: number; r1: number; c0: number; c1: number } | undefined, includeHeader: boolean): string {
  const delim = format === "csv" ? "," : "\t";
  const r0 = range ? Math.min(range.r0, range.r1) : 0;
  const r1 = range ? Math.max(range.r0, range.r1) : view.length - 1;
  const c0 = range ? Math.min(range.c0, range.c1) : 0;
  const c1 = range ? Math.max(range.c0, range.c1) : columns.length - 1;
  const lines: string[] = [];
  // TSV for Excel: tabs/newlines inside cells are quoted the same way Excel expects.
  if (includeHeader) lines.push(columns.slice(c0, c1 + 1).map((c) => csvField(c, delim)).join(delim));
  for (let r = r0; r <= r1 && r < view.length; r++) {
    const row = rows[view[r]];
    const out: string[] = [];
    for (let c = c0; c <= c1; c++) out.push(csvField(row[c] ?? null, delim));
    lines.push(out.join(delim));
  }
  return lines.join("\r\n");
}

function pathToString(parts: (string | number)[]): string {
  return "$" + parts.map((p) => (typeof p === "number" ? `[${p}]` : /^[A-Za-z_$][\w$]*$/.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`)).join("");
}

function cellInfo(row: number, column: number): CellInfo {
  const src = view[row];
  const value = String(rows[src]?.[column] ?? "");
  if (!raw || src === undefined) {
    const span = src === undefined ? undefined : csvDoc?.records[src];
    return { path: "", pathParts: [], drillable: false, value, lines: span && { from: span.line + 1, to: span.line + span.lines } };
  }
  let parts: (string | number)[];
  let v: unknown;
  if (jsonMode === "kv") {
    const key = kvKeys?.[src] ?? "";
    parts = [...basePath, key];
    v = raw[src];
  } else if (jsonMode === "rows") {
    const keys = rawKeys?.[column] ?? [];
    parts = [...basePath, src, ...keys];
    v = getAt(raw[src], keys);
  } else {
    parts = [...basePath, src];
    v = raw[src];
  }
  const line = recordLines ? recordLines[parts[0] as number] ?? 1 : jsonLine(jsonText, parts);
  return { path: pathToString(parts), pathParts: parts, drillable: v !== null && typeof v === "object", value, lines: { from: line, to: line } };
}

self.onmessage = (ev: MessageEvent<{ id: number; msg: Request }>) => {
  const { id, msg } = ev.data;
  let result: unknown;
  try {
    switch (msg.op) {
      case "load": {
        const req = msg.req;
        const prev = { columns, sort: sortState, filter: filterState };
        if (req.kind !== "csv") csvDoc = null;
        if (req.kind === "csv") result = loadCsv(req);
        else if (req.kind === "json") result = loadJson(req);
        else if (req.kind === "env") {
          raw = null; jsonMode = undefined; columns = ["key", "value", "line"];
          rows = req.entries.map((e) => [e.key, e.value, e.line]);
          result = finish(false, rows.length);
        } else {
          raw = null; jsonMode = undefined; columns = req.columns; rows = req.rows;
          result = finish(false, rows.length);
        }
        // Same data reloaded after a text change (typing, undo, tail): keep the user's sort and filters.
        if ((req.kind === "csv" || req.kind === "json") && req.keepView && !(result as LoadResult).error && sameColumns(prev.columns, columns)) {
          const hasFilter = !!prev.filter.quick.trim() || Object.values(prev.filter.filters).some((v) => v.trim());
          if (prev.sort || hasFilter) {
            sortState = prev.sort;
            filterState = prev.filter;
            (result as LoadResult).rowCount = applyView();
          }
          (result as LoadResult).viewKept = true;
        }
        break;
      }
      case "rows": {
        const out: Cell[][] = [];
        for (let r = msg.start; r < Math.min(msg.end, view.length); r++) out.push(rows[view[r]]);
        result = out;
        break;
      }
      case "sort":
        sortState = msg.dir ? { column: msg.column, dir: msg.dir } : null;
        result = applyView();
        break;
      case "filter":
        filterState = { filters: msg.filters, quick: msg.quick };
        result = applyView();
        break;
      case "stats":
        result = stats(msg.column);
        break;
      case "export":
        result = exportData(msg.format, msg.range, msg.includeHeader);
        break;
      case "cellInfo":
        result = cellInfo(msg.row, msg.column);
        break;
      case "editCells":
        result = editCells(msg.cells);
        break;
      case "renameColumn":
        result = renameColumn(msg.column, msg.name);
        break;
      case "addRow":
        result = addRow();
        break;
      case "deleteRows":
        result = deleteRows(msg.rows);
        break;
    }
    (self as unknown as Worker).postMessage({ id, ok: true, result });
  } catch (e) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: (e as Error).message });
  }
};
