import type { Diagnostic, WebLinter } from "./types";

export const CANDIDATE_DELIMITERS = [",", ";", "\t", "|"] as const;

/** Picks the delimiter with the most consistent, non-zero per-line count over the first lines (quotes respected). */
export function sniffDelimiter(text: string, hint?: string): string {
  if (hint === "tsv") return "\t";
  const sample = text.slice(0, 64 * 1024);
  let best = ",";
  let bestScore = -1;
  for (const d of CANDIDATE_DELIMITERS) {
    const counts = countFieldsPerRecord(sample, d, 30).slice(0, -1).filter((c) => c > 0);
    if (counts.length === 0) continue;
    const first = counts[0];
    if (first < 2) continue;
    const consistent = counts.filter((c) => c === first).length / counts.length;
    const score = consistent * 100 + Math.min(first, 50);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

/** Field counts per record (quoted newlines do not split records). Stops after maxRecords. */
export function countFieldsPerRecord(text: string, delim: string, maxRecords = Infinity): number[] {
  const counts: number[] = [];
  let fields = 1;
  let inQuotes = false;
  let atFieldStart = true;
  let empty = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i + 1] === '"') i++; else inQuotes = false; }
      continue;
    }
    if (c === '"' && atFieldStart) { inQuotes = true; atFieldStart = false; empty = false; continue; }
    if (c === delim) { fields++; atFieldStart = true; empty = false; continue; }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      counts.push(empty ? 0 : fields);
      if (counts.length >= maxRecords) return counts;
      fields = 1; atFieldStart = true; empty = true;
      continue;
    }
    atFieldStart = false;
    empty = false;
  }
  if (!empty) counts.push(fields);
  return counts;
}

export function lintCsv(text: string, uri: string, source = "scratchpad-csv"): Diagnostic[] {
  const delim = sniffDelimiter(text, /\.tsv$|\.tab$/i.test(uri) ? "tsv" : undefined);
  const out: Diagnostic[] = [];
  let line = 1;
  let recordStartLine = 1;
  let fields = 1;
  let expected = -1;
  let inQuotes = false;
  let quoteLine = 0;
  let quoteCol = 0;
  let col = 1;
  let atFieldStart = true;
  let empty = true;
  const MAX = 200;
  const endRecord = () => {
    if (!empty) {
      if (expected < 0) expected = fields;
      else if (fields !== expected && out.length < MAX) {
        out.push({ line: recordStartLine, col: 1, endLine: recordStartLine, endCol: 2, severity: "warning", ruleId: "CSV.RaggedRow", message: `Row has ${fields} fields; the header has ${expected}.`, source });
      }
    }
    fields = 1; atFieldStart = true; empty = true;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i + 1] === '"') { i++; col++; } else inQuotes = false; }
      else if (c === "\n") { line++; col = 0; }
      col++;
      continue;
    }
    if (c === '"') {
      if (atFieldStart) { inQuotes = true; quoteLine = line; quoteCol = col; atFieldStart = false; empty = false; }
      else if (out.length < MAX) out.push({ line, col, endLine: line, endCol: col + 1, severity: "warning", ruleId: "CSV.StrayQuote", message: "Quote inside an unquoted field. Quote the whole field and double inner quotes (\"\").", source });
      col++;
      continue;
    }
    if (c === delim) { fields++; atFieldStart = true; empty = false; col++; continue; }
    if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRecord();
      line++; col = 1; recordStartLine = line;
      continue;
    }
    atFieldStart = false; empty = false; col++;
  }
  if (inQuotes) out.push({ line: quoteLine, col: quoteCol, endLine: quoteLine, endCol: quoteCol + 1, severity: "error", ruleId: "CSV.UnclosedQuote", message: "Quoted field is never closed; the rest of the file is read as one value.", source });
  else endRecord();
  return out;
}

export function createCsvLinter(): WebLinter {
  return { id: "web-csv", languages: ["csv", "tsv"], lint: async (text, uri) => lintCsv(text, uri) };
}
