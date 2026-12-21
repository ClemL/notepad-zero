/**
 * CSV write-back (spec §4.5, "Grid editing → write back"). Pure functions, used by the grid worker and tested
 * directly.
 *
 * The grid never regenerates the whole file. It knows which text lines each record occupies and rewrites only
 * the records that changed, so untouched rows keep their exact bytes. Inside an edited record, untouched fields
 * keep their raw text (quotes and all); the edited field is quoted when it was quoted before, when the file
 * quotes every field, or when the new value needs quoting.
 */

/** A record's position in the LF-normalized text: first line (0-based) and number of lines it spans. */
export interface RecordSpan {
  line: number;
  lines: number;
  /** Offsets into the source text [start, end) excluding the record's line break. */
  start: number;
  end: number;
}

export interface RawField {
  raw: string;
  quoted: boolean;
}

/** Edits expressed on 0-based line numbers of the LF text, applied together as one undoable edit. */
export type LineOp =
  | { kind: "replace"; startLine: number; endLine: number; text: string }
  | { kind: "delete"; startLine: number; endLine: number }
  | { kind: "insertAfter"; line: number; text: string }
  | { kind: "insertAtStart"; text: string };

export type QuoteStyle = "minimal" | "all";

const QUOTE = '"';

/**
 * Splits text into records the same way PapaParse does (quote-aware, `\n` separated) and drops records that
 * are empty after removing delimiters, quotes and whitespace (PapaParse `skipEmptyLines: "greedy"`).
 * `limit` stops after that many kept records.
 */
export function scanRecords(text: string, delimiter: string, limit = Infinity): RecordSpan[] {
  const out: RecordSpan[] = [];
  let start = 0;
  let line = 0;
  let startLine = 0;
  let inQuotes = false;
  const n = text.length;
  const push = (end: number) => {
    const body = text.slice(start, end);
    if (!isBlankRecord(body, delimiter)) out.push({ line: startLine, lines: line - startLine + 1, start, end });
  };
  for (let i = 0; i < n && out.length < limit; i++) {
    const ch = text.charCodeAt(i);
    if (ch === 34 /* " */) {
      if (inQuotes && text.charCodeAt(i + 1) === 34) { i++; continue; }
      inQuotes = !inQuotes;
    } else if (ch === 10 /* \n */) {
      if (inQuotes) { line++; continue; }
      push(i);
      line++;
      start = i + 1;
      startLine = line;
    }
  }
  if (start < n && out.length < limit) push(n);
  return out;
}

function isBlankRecord(body: string, delimiter: string): boolean {
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === QUOTE || ch === delimiter || ch === " " || ch === "\t" || ch === "\r") continue;
    return false;
  }
  return true;
}

/** Splits one raw record into fields, keeping each field's raw text and whether it was quoted. */
export function splitRawRecord(raw: string, delimiter: string): RawField[] {
  const fields: RawField[] = [];
  let i = 0;
  const n = raw.length;
  for (;;) {
    const start = i;
    let quoted = false;
    if (raw[i] === QUOTE) {
      quoted = true;
      i++;
      while (i < n) {
        if (raw[i] === QUOTE) {
          if (raw[i + 1] === QUOTE) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
    }
    while (i < n && !raw.startsWith(delimiter, i)) i++;
    fields.push({ raw: raw.slice(start, i), quoted });
    if (i >= n) break;
    i += delimiter.length;
  }
  return fields;
}

export function needsQuoting(value: string, delimiter: string): boolean {
  return value.includes(delimiter) || value.includes(QUOTE) || value.includes("\n") || value.includes("\r");
}

export function quote(value: string): string {
  return QUOTE + value.replace(/"/g, '""') + QUOTE;
}

export function formatField(value: string, delimiter: string, forceQuote: boolean): string {
  return forceQuote || needsQuoting(value, delimiter) ? quote(value) : value;
}

/** "all" when nearly every non-empty field in the sample is quoted (files written with QUOTE_ALL). */
export function detectQuoteStyle(text: string, records: RecordSpan[], delimiter: string, sample = 200): QuoteStyle {
  let quoted = 0;
  let total = 0;
  for (const r of records.slice(0, sample)) {
    for (const f of splitRawRecord(text.slice(r.start, r.end), delimiter)) {
      if (f.raw === "") continue;
      total++;
      if (f.quoted) quoted++;
    }
  }
  return total > 0 && quoted / total >= 0.9 ? "all" : "minimal";
}

/** Rewrites one field of a raw record; other fields keep their raw text. Short records are padded. */
export function replaceField(raw: string, column: number, value: string, delimiter: string, style: QuoteStyle): string {
  const fields = splitRawRecord(raw, delimiter);
  while (fields.length <= column) fields.push({ raw: "", quoted: false });
  const old = fields[column];
  fields[column] = { raw: formatField(value, delimiter, old.quoted || style === "all"), quoted: true };
  return fields.map((f) => f.raw).join(delimiter);
}

export function buildRecord(values: string[], delimiter: string, style: QuoteStyle): string {
  return values.map((v) => formatField(v, delimiter, style === "all")).join(delimiter);
}

export function lineCount(s: string): number {
  let n = 1;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return n;
}

/**
 * Applies LineOps to LF text (the same semantics the editor uses), for tests and for hosts without Monaco.
 * Ops must not overlap; they are applied bottom-up.
 */
export function applyLineOps(text: string, ops: LineOp[]): string {
  const lines = text.split("\n");
  const sorted = [...ops].sort((a, b) => opLine(b) - opLine(a));
  for (const op of sorted) {
    switch (op.kind) {
      case "replace":
        lines.splice(op.startLine, op.endLine - op.startLine + 1, ...op.text.split("\n"));
        break;
      case "delete":
        lines.splice(op.startLine, op.endLine - op.startLine + 1);
        break;
      case "insertAfter":
        lines.splice(op.line + 1, 0, ...op.text.split("\n"));
        break;
      case "insertAtStart":
        lines.splice(0, 0, ...op.text.split("\n"));
        break;
    }
  }
  return lines.join("\n");
}

function opLine(op: LineOp): number {
  return op.kind === "insertAfter" ? op.line + 0.5 : op.kind === "insertAtStart" ? -1 : op.startLine;
}

/**
 * Mutable record table for one CSV document: tracks where each data record lives as edits shift lines.
 * `records[i]` is data row i (the header record, if any, is kept separately).
 */
export class CsvDocument {
  /** Rewritten raw text of edited or added records. */
  private readonly rawByRecord = new WeakMap<RecordSpan, string>();
  readonly style: QuoteStyle;

  constructor(
    private readonly source: string,
    readonly delimiter: string,
    readonly header: RecordSpan | null,
    readonly records: RecordSpan[],
  ) {
    this.style = detectQuoteStyle(source, header ? [header, ...records] : records, delimiter);
  }

  static parse(text: string, delimiter: string, hasHeader: boolean, limit = Infinity): CsvDocument {
    const all = scanRecords(text, delimiter, limit === Infinity ? Infinity : limit + (hasHeader ? 1 : 0));
    const header = hasHeader && all.length ? all[0] : null;
    return new CsvDocument(text, delimiter, header, hasHeader ? all.slice(1) : all);
  }

  raw(row: number): string {
    const r = this.records[row];
    return this.rawByRecord.get(r) ?? this.source.slice(r.start, r.end);
  }

  private shiftAfter(row: number, delta: number): void {
    if (!delta) return;
    for (let i = row + 1; i < this.records.length; i++) this.records[i].line += delta;
  }

  /** Sets one cell; returns the edit for the record's lines. */
  editCell(row: number, column: number, value: string): LineOp {
    return this.editRow(row, new Map([[column, value]]));
  }

  /** Sets several cells of one record; returns one edit for the record's lines. */
  editRow(row: number, changes: Map<number, string>): LineOp {
    const r = this.records[row];
    let next = this.raw(row);
    for (const [column, value] of changes) next = replaceField(next, column, value, this.delimiter, this.style);
    const op: LineOp = { kind: "replace", startLine: r.line, endLine: r.line + r.lines - 1, text: next };
    const lines = lineCount(next);
    this.shiftAfter(row, lines - r.lines);
    r.lines = lines;
    this.rawByRecord.set(r, next);
    return op;
  }

  /** Renames a column in the header record; returns the edit. Throws when the file has no header row. */
  renameColumn(column: number, name: string): LineOp {
    const h = this.header;
    if (!h) throw new Error("This file has no header row to rename.");
    const next = replaceField(this.rawByRecord.get(h) ?? this.source.slice(h.start, h.end), column, name, this.delimiter, this.style);
    const op: LineOp = { kind: "replace", startLine: h.line, endLine: h.line + h.lines - 1, text: next };
    const lines = lineCount(next);
    this.shiftAfter(-1, lines - h.lines);
    h.lines = lines;
    this.rawByRecord.set(h, next);
    return op;
  }

  /** Appends a record after the last data record (or the header); returns the edit. */
  addRow(values: string[]): LineOp {
    const text = buildRecord(values, this.delimiter, this.style);
    const last = this.records[this.records.length - 1] ?? this.header;
    const span: RecordSpan = { line: last ? last.line + last.lines : 0, lines: lineCount(text), start: 0, end: 0 };
    this.rawByRecord.set(span, text);
    this.records.push(span);
    return last ? { kind: "insertAfter", line: last.line + last.lines - 1, text } : { kind: "insertAtStart", text };
  }

  /**
   * Deletes data rows. Consecutive rows become one op (so ops never overlap); a run that reaches the end of the
   * records also removes the line break before it.
   */
  deleteRows(rows: number[]): LineOp[] {
    const sorted = [...new Set(rows)].filter((r) => r >= 0 && r < this.records.length).sort((a, b) => a - b);
    const groups: [number, number][] = [];
    for (const r of sorted) {
      const g = groups[groups.length - 1];
      if (g && g[1] === r - 1) g[1] = r;
      else groups.push([r, r]);
    }
    const ops: LineOp[] = [];
    for (const [a, b] of groups) ops.push({ kind: "delete", startLine: this.records[a].line, endLine: this.records[b].line + this.records[b].lines - 1 });
    // Update the table bottom-up so earlier indices stay valid.
    for (let gi = groups.length - 1; gi >= 0; gi--) {
      const [a, b] = groups[gi];
      const removed = this.records[b].line + this.records[b].lines - this.records[a].line;
      this.shiftAfter(b, -removed);
      this.records.splice(a, b - a + 1);
    }
    return ops;
  }
}
