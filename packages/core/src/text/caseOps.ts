/** Case conversions (spec §4.7). */

export const upper = (s: string) => s.toUpperCase();
export const lower = (s: string) => s.toLowerCase();

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s\-_/([{"'])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase());
}

export function sentenceCase(s: string): string {
  return s.toLowerCase().replace(/(^\s*|[.!?]\s+)(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase());
}

/** Splits identifiers or phrases into words: "fooBar_baz-qux Quux" → [foo, Bar, baz, qux, Quux]. */
export function words(s: string): string[] {
  return s
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .split(/[^\p{L}\d]+/u)
    .filter(Boolean);
}

/** Converts each line separately so a column of identifiers can be converted at once. */
function perLine(s: string, f: (line: string) => string): string {
  return s
    .split("\n")
    .map((line) => {
      const m = /^(\s*)(.*?)(\s*)$/s.exec(line)!;
      return m[2] ? m[1] + f(m[2]) + m[3] : line;
    })
    .join("\n");
}

export const camelCase = (s: string) =>
  perLine(s, (l) => words(l).map((w, i) => (i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(""));
export const pascalCase = (s: string) => perLine(s, (l) => words(l).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(""));
export const snakeCase = (s: string) => perLine(s, (l) => words(l).map((w) => w.toLowerCase()).join("_"));
export const kebabCase = (s: string) => perLine(s, (l) => words(l).map((w) => w.toLowerCase()).join("-"));
export const constantCase = (s: string) => perLine(s, (l) => words(l).map((w) => w.toUpperCase()).join("_"));

export function invertCase(s: string): string {
  let out = "";
  for (const ch of s) {
    const u = ch.toUpperCase();
    out += ch === u ? ch.toLowerCase() : u;
  }
  return out;
}

export const CASE_OPS = { upper, lower, titleCase, sentenceCase, invertCase, camelCase, pascalCase, snakeCase, kebabCase, constantCase } as const;
export type CaseOp = keyof typeof CASE_OPS;
