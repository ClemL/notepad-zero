import type { SearchQuery } from "../providers";

/**
 * Find/replace engine shared by "Replace All in all open tabs" and web Find in Files.
 * Regex flavor is JavaScript (ECMAScript), not Notepad++'s Boost. Differences that matter are
 * documented in docs/regex.md; the replacement string accepts both `$1` and Notepad++-style `\1`.
 */

export class InvalidPatternError extends Error {}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildRegex(q: Pick<SearchQuery, "pattern" | "isRegex" | "matchCase" | "wholeWord">): RegExp {
  if (!q.pattern) throw new InvalidPatternError("Empty search pattern.");
  let src = q.isRegex ? q.pattern : escapeRegex(q.pattern);
  if (q.wholeWord) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  const flags = "gmu" + (q.matchCase ? "" : "i");
  try {
    return new RegExp(src, flags);
  } catch (e) {
    // Retry without the unicode flag: some legacy patterns (e.g. "\-") are invalid under /u.
    try {
      const noU = q.wholeWord ? src.replace(/\\p\{L\}\\p\{N\}_/g, "\\w") : src;
      return new RegExp(noU, flags.replace("u", ""));
    } catch {
      throw new InvalidPatternError((e as Error).message);
    }
  }
}

/**
 * Converts a user replacement string into a function usable with String.replace.
 * Regex mode: `\n`, `\r`, `\t`, `\\`, `\0` (whole match), `\1`..`\9` and `$1`, `$&`, `$<name>` are supported.
 * Literal mode: the replacement is inserted verbatim (no `$` interpretation).
 */
export function compileReplacement(replacement: string, isRegex: boolean): (match: string, ...rest: unknown[]) => string {
  if (!isRegex) return () => replacement;
  type Part = string | { group: number | string };
  const parts: Part[] = [];
  let buf = "";
  for (let i = 0; i < replacement.length; i++) {
    const c = replacement[i];
    const n = replacement[i + 1];
    if (c === "\\" && n !== undefined) {
      i++;
      if (n === "n") buf += "\n";
      else if (n === "r") buf += "\r";
      else if (n === "t") buf += "\t";
      else if (n === "\\") buf += "\\";
      else if (/[0-9]/.test(n)) { parts.push(buf); buf = ""; parts.push({ group: Number(n) }); }
      else buf += "\\" + n;
    } else if (c === "$" && n !== undefined) {
      if (n === "$") { buf += "$"; i++; }
      else if (n === "&") { parts.push(buf); buf = ""; parts.push({ group: 0 }); i++; }
      else if (/[0-9]/.test(n)) {
        const two = replacement.slice(i + 1, i + 3);
        const num = /^[0-9]{2}$/.test(two) ? two : n;
        parts.push(buf); buf = ""; parts.push({ group: Number(num) });
        i += num.length;
      } else if (n === "<") {
        const end = replacement.indexOf(">", i + 2);
        if (end > 0) { parts.push(buf); buf = ""; parts.push({ group: replacement.slice(i + 2, end) }); i = end; }
        else buf += c;
      } else buf += c;
    } else buf += c;
  }
  parts.push(buf);
  return (match: string, ...rest: unknown[]) => {
    // rest = [g1, g2, ..., offset, input, groups?]
    let groupsObj: Record<string, string> | undefined;
    const last = rest[rest.length - 1];
    if (last && typeof last === "object") groupsObj = last as Record<string, string>;
    const numbered = rest.slice(0, groupsObj ? -3 : -2) as (string | undefined)[];
    let out = "";
    for (const p of parts) {
      if (typeof p === "string") out += p;
      else if (typeof p.group === "number") out += p.group === 0 ? match : (numbered[p.group - 1] ?? "");
      else out += groupsObj?.[p.group] ?? "";
    }
    return out;
  };
}

export interface TextMatch {
  index: number;
  length: number;
  line: number; // 1-based
  column: number; // 1-based
  lineText: string;
}

export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], index: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export function findMatches(text: string, q: SearchQuery | RegExp, limit = 100_000): TextMatch[] {
  const re = q instanceof RegExp ? new RegExp(q.source, q.flags) : buildRegex(q);
  const out: TextMatch[] = [];
  let starts: number[] | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; if (re.lastIndex > text.length) break; continue; }
    starts ??= lineStarts(text);
    const li = lineOf(starts, m.index);
    const lineEnd = li + 1 < starts.length ? starts[li + 1] - 1 : text.length;
    out.push({
      index: m.index,
      length: m[0].length,
      line: li + 1,
      column: m.index - starts[li] + 1,
      lineText: text.slice(starts[li], lineEnd).replace(/\r$/, ""),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function countMatches(text: string, q: SearchQuery): number {
  const re = buildRegex(q);
  let n = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; if (re.lastIndex > text.length) break; continue; }
    n++;
  }
  return n;
}

export function replaceAllInText(text: string, q: SearchQuery, replacement: string): { text: string; count: number } {
  const re = buildRegex(q);
  const fn = compileReplacement(replacement, q.isRegex);
  let count = 0;
  const out = text.replace(re, (...args: unknown[]) => {
    const match = args[0] as string;
    if (match.length === 0) return match; // never replace empty matches (e.g. "^" alone) in bulk mode
    count++;
    return fn(match, ...args.slice(1));
  });
  return { text: out, count };
}

/** Matches "*.sql;*.ps1" style filters against a file name or relative path. Empty filter matches all. */
export function globToRegex(glob: string): RegExp {
  const src = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*\/?/g, "\u0000")
    .replace(/\*/g, "[^/\\\\]*")
    .replace(/\?/g, "[^/\\\\]")
    .replace(/\u0000/g, ".*");
  return new RegExp(`(^|[/\\\\])${src}$`, "i");
}

export function matchesFilter(path: string, include?: string, exclude?: string): boolean {
  const inc = (include ?? "").split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  const exc = (exclude ?? "").split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  if (exc.some((g) => globToRegex(g).test(path))) return false;
  return inc.length === 0 || inc.some((g) => globToRegex(g).test(path));
}

/** Folders skipped by default in Find in Files (the desktop also honors .gitignore via the `ignore` crate). */
export const DEFAULT_EXCLUDED_DIRS = new Set(["node_modules", ".git", "bin", "obj", "dist", "target", ".vs", ".idea", "packages", "__pycache__"]);

/** Heuristic binary check on the first 8 KB. */
export function looksBinary(bytes: Uint8Array): boolean {
  const n = Math.min(bytes.length, 8192);
  if (n >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) return false; // UTF-16 text
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}
