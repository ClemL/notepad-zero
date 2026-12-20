import { PositionMap, type Diagnostic, type WebLinter } from "./types";

/**
 * Browser T-SQL linter (spec §4.3, web column). Token-level, not a full parser: it is deliberately
 * conservative so it does not raise false parse errors on valid T-SQL (procs, GO batches, MERGE, etc.).
 * The desktop build adds full ScriptDom parsing through the .NET sidecar.
 */

export type TokKind = "word" | "qident" | "string" | "number" | "var" | "sysvar" | "temp" | "punct" | "go";
export interface Tok { kind: TokKind; text: string; upper: string; start: number; end: number; }

export interface TokenizeResult { tokens: Tok[]; errors: { start: number; end: number; message: string }[]; }

export function tokenizeTsql(text: string): TokenizeResult {
  const tokens: Tok[] = [];
  const errors: TokenizeResult["errors"] = [];
  const n = text.length;
  let i = 0;
  let lineStartOnly = true; // only whitespace seen since the start of the line
  const push = (kind: TokKind, start: number, end: number) => {
    const t = text.slice(start, end);
    tokens.push({ kind, text: t, upper: t.toUpperCase(), start, end });
    lineStartOnly = false;
  };
  while (i < n) {
    const c = text[i];
    if (c === "\n") { i++; lineStartOnly = true; continue; }
    if (c === " " || c === "\t" || c === "\r" || c === "\f") { i++; continue; }
    // GO batch separator: alone on its line, optionally followed by a count and/or a comment.
    if (lineStartOnly && (c === "G" || c === "g")) {
      const m = /^go(?:[ \t]+\d+)?[ \t]*(?:--[^\n]*)?(?=\r?\n|$)/i.exec(text.slice(i, i + 200));
      if (m) { push("go", i, i + 2); i += m[0].length; continue; }
    }
    if (c === "-" && text[i + 1] === "-") { while (i < n && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") {
      // T-SQL block comments nest.
      const start = i;
      let depth = 0;
      while (i < n) {
        if (text[i] === "/" && text[i + 1] === "*") { depth++; i += 2; }
        else if (text[i] === "*" && text[i + 1] === "/") { depth--; i += 2; if (depth === 0) break; }
        else i++;
      }
      if (depth > 0) errors.push({ start, end: start + 2, message: "Unterminated block comment (/* without */)." });
      continue;
    }
    if (c === "'" || ((c === "N" || c === "n") && text[i + 1] === "'")) {
      const start = i;
      i += c === "'" ? 1 : 2;
      let closed = false;
      while (i < n) {
        if (text[i] === "'") { if (text[i + 1] === "'") { i += 2; continue; } i++; closed = true; break; }
        i++;
      }
      if (!closed) errors.push({ start, end: start + 1, message: "Unterminated string literal." });
      push("string", start, i);
      continue;
    }
    if (c === "[") {
      const start = i++;
      let closed = false;
      while (i < n) { if (text[i] === "]") { if (text[i + 1] === "]") { i += 2; continue; } i++; closed = true; break; } i++; }
      if (!closed) errors.push({ start, end: start + 1, message: "Unterminated bracketed identifier ([ without ])." });
      push("qident", start, i);
      continue;
    }
    if (c === '"') {
      const start = i++;
      let closed = false;
      while (i < n) { if (text[i] === '"') { if (text[i + 1] === '"') { i += 2; continue; } i++; closed = true; break; } i++; }
      if (!closed) errors.push({ start, end: start + 1, message: 'Unterminated quoted identifier (" without ").' });
      push("qident", start, i);
      continue;
    }
    if (c === "@") {
      const start = i;
      const sys = text[i + 1] === "@";
      i += sys ? 2 : 1;
      while (i < n && /[\w@$#]/.test(text[i])) i++;
      push(sys ? "sysvar" : "var", start, i);
      continue;
    }
    if (c === "#") {
      const start = i;
      while (i < n && /[\w@$#]/.test(text[i])) i++;
      push("temp", start, i);
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(text[i + 1] ?? ""))) {
      const start = i;
      if (c === "0" && (text[i + 1] === "x" || text[i + 1] === "X")) { i += 2; while (i < n && /[0-9a-fA-F]/.test(text[i])) i++; }
      else { while (i < n && /[0-9.eE]/.test(text[i])) { if ((text[i] === "e" || text[i] === "E") && /[+-]/.test(text[i + 1] ?? "")) i++; i++; } }
      push("number", start, i);
      continue;
    }
    if (/[\p{L}_]/u.test(c)) {
      const start = i;
      while (i < n && /[\p{L}\p{N}_$@#]/u.test(text[i])) i++;
      push("word", start, i);
      continue;
    }
    push("punct", i, i + 1);
    i++;
  }
  return { tokens, errors };
}

const STATEMENT_STARTERS = new Set([
  "SELECT", "INSERT", "UPDATE", "DELETE", "MERGE", "IF", "ELSE", "WHILE", "BEGIN", "END", "DECLARE", "SET", "EXEC", "EXECUTE",
  "RETURN", "PRINT", "CREATE", "ALTER", "DROP", "TRUNCATE", "COMMIT", "ROLLBACK", "RAISERROR", "THROW", "USE", "GRANT", "DENY",
  "REVOKE", "FETCH", "OPEN", "CLOSE", "DEALLOCATE", "BREAK", "CONTINUE", "WAITFOR", "GOTO", "SAVE",
]);

const CONDITION_KEYWORDS = new Set(["WHERE", "ON", "HAVING", "WHEN", "IF", "WHILE", "AND", "OR", "NOT"]);
const ASSIGN_KEYWORDS = new Set(["SET", "SELECT", "VALUES", "UPDATE", "DECLARE", "THEN", "ELSE", "RETURN"]);

export interface TsqlLintOptions { source?: string; }

export function lintTsql(text: string, opts: TsqlLintOptions = {}): Diagnostic[] {
  const src = opts.source ?? "scratchpad-tsql";
  const pm = new PositionMap(text);
  const { tokens, errors } = tokenizeTsql(text);
  const out: Diagnostic[] = errors.map((e) => pm.diag(e.start, e.end, "error", "SP000", e.message, src));
  const d = (t: Tok, sev: Diagnostic["severity"], rule: string, msg: string, endTok?: Tok) => out.push(pm.diag(t.start, (endTok ?? t).end, sev, rule, msg, src));

  // Split into batches at GO.
  const batches: Tok[][] = [[]];
  for (const t of tokens) {
    if (t.kind === "go") batches.push([]);
    else batches[batches.length - 1].push(t);
  }

  const declaredEarlier = new Map<string, Tok>(); // lower-case var name -> declaring token (any earlier batch)
  for (const batch of batches) {
    lintBatch(batch, d, declaredEarlier);
  }
  return out;
}

type Emit = (t: Tok, sev: Diagnostic["severity"], rule: string, msg: string, endTok?: Tok) => void;

function isKw(t: Tok | undefined, ...kws: string[]): boolean {
  return !!t && t.kind === "word" && kws.includes(t.upper);
}

function lintBatch(b: Tok[], d: Emit, declaredEarlier: Map<string, Tok>): void {
  if (b.length === 0) return;

  // --- SP000: parentheses balance
  const parens: Tok[] = [];
  for (const t of b) {
    if (t.kind !== "punct") continue;
    if (t.text === "(") parens.push(t);
    else if (t.text === ")") { if (!parens.pop()) d(t, "error", "SP000", "Unmatched closing parenthesis."); }
  }
  for (const t of parens) d(t, "error", "SP000", "Unclosed parenthesis in this batch.");

  // --- SP005: CREATE/ALTER PROC|FUNCTION|VIEW|TRIGGER|SCHEMA must be first in batch
  for (let i = 0; i < b.length; i++) {
    const t = b[i];
    if (!isKw(t, "CREATE", "ALTER")) continue;
    let j = i + 1;
    if (isKw(b[j], "OR") && isKw(b[j + 1], "ALTER")) j += 2;
    if (isKw(b[j], "PROC", "PROCEDURE", "FUNCTION", "VIEW", "TRIGGER", "SCHEMA")) {
      // Inside a trigger/proc a nested CREATE is not possible anyway; only the batch head matters.
      if (i > 0 && !(t.upper === "ALTER" && isKw(b[i - 1], "OR"))) {
        d(t, "error", "SP005", `${t.upper} ${b[j].upper} must be the first statement in a batch. Add GO before it.`, b[j]);
      }
      break;
    }
  }
  const isModuleBatch = (() => {
    const first = b[0];
    if (!isKw(first, "CREATE", "ALTER")) return false;
    let j = 1;
    if (isKw(b[j], "OR") && isKw(b[j + 1], "ALTER")) j += 2;
    return isKw(b[j], "PROC", "PROCEDURE", "FUNCTION", "TRIGGER");
  })();

  // --- SP006: variable declared in an earlier batch used after GO
  const declaredHere = new Set<string>();
  for (let i = 0; i < b.length; i++) {
    const t = b[i];
    if (isKw(t, "DECLARE")) {
      // DECLARE @a int, @b varchar(10) = 'x', @t TABLE (...)
      let depth = 0;
      for (let j = i + 1; j < b.length; j++) {
        const u = b[j];
        if (u.text === "(") depth++;
        else if (u.text === ")") depth--;
        else if (u.text === ";" && depth === 0) break;
        else if (depth === 0 && u.kind === "word" && STATEMENT_STARTERS.has(u.upper) && u.upper !== "SET") break;
        if (u.kind === "var" && depth === 0 && (j === i + 1 || b[j - 1].text === ",")) declaredHere.add(u.text.toLowerCase());
      }
    }
  }
  if (!isModuleBatch) {
    const reported = new Set<string>();
    for (const t of b) {
      if (t.kind !== "var") continue;
      const name = t.text.toLowerCase();
      if (declaredHere.has(name) || reported.has(name)) continue;
      if (declaredEarlier.has(name)) {
        reported.add(name);
        d(t, "error", "SP006", `${t.text} was declared in an earlier batch. Variables do not survive GO; redeclare it in this batch.`);
      }
    }
  }
  for (const v of declaredHere) declaredEarlier.set(v, b[0]);

  // --- SP004: BEGIN/END balance (CASE...END, BEGIN TRY/CATCH...END TRY/CATCH)
  type Frame = { kind: "BEGIN" | "TRY" | "CATCH" | "CASE"; tok: Tok };
  const stack: Frame[] = [];
  for (let i = 0; i < b.length; i++) {
    const t = b[i];
    if (t.kind !== "word") continue;
    if (t.upper === "BEGIN") {
      const nx = b[i + 1];
      if (isKw(nx, "TRAN", "TRANSACTION", "DISTRIBUTED", "DIALOG", "CONVERSATION")) continue;
      if (isKw(nx, "TRY")) { stack.push({ kind: "TRY", tok: t }); i++; continue; }
      if (isKw(nx, "CATCH")) { stack.push({ kind: "CATCH", tok: t }); i++; continue; }
      stack.push({ kind: "BEGIN", tok: t });
    } else if (t.upper === "CASE") {
      stack.push({ kind: "CASE", tok: t });
    } else if (t.upper === "END") {
      const nx = b[i + 1];
      if (isKw(nx, "CONVERSATION")) continue;
      const want: Frame["kind"] | null = isKw(nx, "TRY") ? "TRY" : isKw(nx, "CATCH") ? "CATCH" : null;
      const top = stack.pop();
      if (!top) { d(t, "error", "SP004", "END without a matching BEGIN or CASE.", want ? nx : undefined); continue; }
      if (want && top.kind !== want) {
        d(t, "error", "SP004", `END ${want} does not match the open ${top.kind === "BEGIN" ? "BEGIN" : top.kind === "CASE" ? "CASE" : "BEGIN " + top.kind}.`, nx);
      } else if (!want && (top.kind === "TRY" || top.kind === "CATCH")) {
        d(t, "error", "SP004", `Expected END ${top.kind} to close BEGIN ${top.kind}.`);
      }
      if (want) i++;
    }
  }
  for (const f of stack) {
    const label = f.kind === "BEGIN" || f.kind === "CASE" ? f.kind : `BEGIN ${f.kind}`;
    d(f.tok, "error", "SP004", `${label} is not closed before the end of the batch${f.kind === "CASE" ? " (CASE needs END)" : ""}.`);
  }

  // --- Statement-level rules
  for (let i = 0; i < b.length; i++) {
    const t = b[i];
    const prev = b[i - 1];

    // SP001: SELECT *
    if (t.kind === "punct" && t.text === "*" && prev) {
      let isSelectStar = false;
      let k = i - 1;
      // allow alias.* (t.*)
      if (prev.text === "." && b[i - 2] && (b[i - 2].kind === "word" || b[i - 2].kind === "qident")) k = i - 3;
      let p = b[k];
      // skip TOP (n) / TOP n [PERCENT] / DISTINCT / ALL
      if (p && p.text === ")" ) {
        let depth = 0; let m = k;
        for (; m >= 0; m--) { if (b[m].text === ")") depth++; else if (b[m].text === "(") { depth--; if (depth === 0) break; } }
        if (isKw(b[m - 1], "TOP")) { k = m - 2; p = b[k]; }
      } else if (p && p.kind === "number" && isKw(b[k - 1], "TOP")) { k -= 2; p = b[k]; }
      else if (isKw(p, "PERCENT") && isKw(b[k - 2], "TOP")) { k -= 3; p = b[k]; }
      while (isKw(p, "DISTINCT", "ALL")) { k--; p = b[k]; }
      if (isKw(p, "SELECT")) isSelectStar = true;
      else if (p && p.text === "," ) {
        // SELECT a, * — walk back to confirm we are in a select list
        for (let m = k - 1, depth = 0; m >= 0; m--) {
          if (b[m].text === ")") depth++;
          else if (b[m].text === "(") { if (depth === 0) break; depth--; }
          else if (depth === 0 && isKw(b[m], "SELECT")) { isSelectStar = true; break; }
          else if (depth === 0 && b[m].kind === "word" && ["FROM", "WHERE", "SET", "VALUES", "BY"].includes(b[m].upper)) break;
        }
      }
      if (isSelectStar) {
        // EXISTS (SELECT * ...) is an accepted idiom.
        let s = k;
        while (s >= 0 && !isKw(b[s], "SELECT")) s--;
        const inExists = b[s - 1]?.text === "(" && isKw(b[s - 2], "EXISTS");
        if (!inExists) d(t, "warning", "SP001", "Avoid SELECT *; list the columns explicitly so schema changes do not break callers.");
      }
    }

    // SP003: NOLOCK / READUNCOMMITTED
    if (isKw(t, "NOLOCK", "READUNCOMMITTED") && prev && (prev.text === "(" || prev.text === ",")) {
      d(t, "warning", "SP003", `${t.upper} can return uncommitted, duplicated or missing rows. Prefer READ COMMITTED SNAPSHOT isolation.`);
    }
    if (isKw(t, "UNCOMMITTED") && isKw(prev, "READ") && isKw(b[i - 2], "LEVEL")) {
      d(b[i - 1], "warning", "SP003", "READ UNCOMMITTED isolation has the same risks as NOLOCK.", t);
    }

    // SP008: comparison with NULL
    if (t.kind === "word" && t.upper === "NULL" && prev && prev.kind === "punct") {
      const op = prev.text === ">" && b[i - 2]?.text === "<" ? "<>" : prev.text === "=" && b[i - 2]?.text === "!" ? "!=" : prev.text;
      if (op === "<>" || op === "!=") d(prev, "warning", "SP008", `"${op} NULL" is never true. Use IS NOT NULL.`, t);
      else if (op === "=" && !["<", ">", "!"].includes(b[i - 2]?.text ?? "")) {
        let ctx: string | null = null;
        for (let m = i - 2, depth = 0; m >= 0; m--) {
          const u = b[m];
          if (u.text === ")") depth++;
          else if (u.text === "(") { if (depth === 0) break; depth--; }
          if (depth !== 0 || u.kind !== "word") continue;
          if (CONDITION_KEYWORDS.has(u.upper)) { ctx = "cond"; break; }
          if (ASSIGN_KEYWORDS.has(u.upper) || u.upper === "UPDATE") { ctx = "assign"; break; }
        }
        if (ctx === "cond") d(prev, "warning", "SP008", '"= NULL" is never true. Use IS NULL.', t);
      }
    }

    // SP002: UPDATE/DELETE without WHERE
    if (isKw(t, "UPDATE", "DELETE")) {
      if (prev && (isKw(prev, "ON", "FOR", "AFTER", "OF", "GRANT", "DENY", "REVOKE", "INSTEAD") || prev.text === "," || prev.text === "(")) continue;
      const nx = b[i + 1];
      if (!nx || nx.text === "(" || isKw(nx, "STATISTICS", "ON", "TO")) continue;
      if (prev && (prev.text === "," && isKw(b[i - 2], "INSERT", "UPDATE", "DELETE", "SELECT"))) continue;
      let hasWhere = false;
      let hasJoin = false;
      let seenSet = false;
      let end = i;
      let depth = 0;
      for (let j = i + 1; j < b.length; j++) {
        const u = b[j];
        end = j;
        if (u.text === "(") { depth++; continue; }
        if (u.text === ")") { if (depth === 0) break; depth--; continue; }
        if (depth > 0) continue;
        if (u.text === ";") break;
        if (u.kind !== "word") continue;
        if (u.upper === "WHERE") { hasWhere = true; break; }
        if (u.upper === "JOIN" || u.upper === "APPLY") hasJoin = true;
        if (u.upper === "SET" && t.upper === "UPDATE" && !seenSet) { seenSet = true; continue; }
        if (u.upper === "WITH" && b[j + 1]?.text === "(") continue; // table hint
        if (u.upper === "SELECT" && isKw(b[j - 1], "UNION", "ALL", "EXCEPT", "INTERSECT")) continue;
        if (STATEMENT_STARTERS.has(u.upper) || u.upper === "WITH") { end = j - 1; break; }
      }
      if (!hasWhere) {
        if (t.upper === "DELETE" && isCursorOrOutput(b, i)) continue;
        if (hasJoin) d(t, "info", "SP002", `${t.upper} has no WHERE clause; rows are limited only by the JOIN. Confirm this is intended.`, b[Math.min(i + 1, end)]);
        else d(t, "warning", "SP002", `${t.upper} without WHERE affects every row in the table.`, b[Math.min(i + 1, end)]);
      }
    }
  }
}

function isCursorOrOutput(b: Tok[], i: number): boolean {
  // "OUTPUT deleted.*" uses the DELETED pseudo-table name, not a statement.
  return isKw(b[i - 1], "OUTPUT") || b[i + 1]?.text === ".";
}

export function createTsqlLinter(): WebLinter {
  return {
    id: "web-tsql",
    languages: ["sql"],
    lint: async (text) => lintTsql(text),
  };
}
