/** Notepad++ "Line Operations" (spec §4.7). All functions take and return LF-joined text. */

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: false });

function lines(text: string): string[] {
  return text.split("\n");
}

export function sortLines(text: string, order: "asc" | "desc" = "asc", caseSensitive = true): string {
  const ls = lines(text);
  ls.sort(caseSensitive ? (a, b) => (a < b ? -1 : a > b ? 1 : 0) : (a, b) => collator.compare(a, b));
  if (order === "desc") ls.reverse();
  return ls.join("\n");
}

/** Numeric sort: lines are compared by the leading number; non-numeric lines sort last, stable. */
export function sortLinesNumeric(text: string, order: "asc" | "desc" = "asc"): string {
  const ls = lines(text).map((l, i) => ({ l, i, n: parseFloat(l.trim().replace(/,/g, "")) }));
  ls.sort((a, b) => {
    const an = Number.isNaN(a.n);
    const bn = Number.isNaN(b.n);
    if (an && bn) return a.i - b.i;
    if (an) return 1;
    if (bn) return -1;
    return order === "asc" ? a.n - b.n || a.i - b.i : b.n - a.n || a.i - b.i;
  });
  return ls.map((x) => x.l).join("\n");
}

export function removeDuplicateLines(text: string, consecutiveOnly = false): string {
  const ls = lines(text);
  if (consecutiveOnly) return ls.filter((l, i) => i === 0 || l !== ls[i - 1]).join("\n");
  const seen = new Set<string>();
  return ls.filter((l) => (seen.has(l) ? false : (seen.add(l), true))).join("\n");
}

export function removeEmptyLines(text: string, includeWhitespaceOnly = true): string {
  return lines(text)
    .filter((l) => (includeWhitespaceOnly ? l.trim() !== "" : l !== ""))
    .join("\n");
}

export function trimTrailing(text: string): string {
  return lines(text).map((l) => l.replace(/[ \t]+$/, "")).join("\n");
}

export function trimLeading(text: string): string {
  return lines(text).map((l) => l.replace(/^[ \t]+/, "")).join("\n");
}

export function trimBoth(text: string): string {
  return lines(text).map((l) => l.trim()).join("\n");
}

export function joinLines(text: string, separator = " "): string {
  return lines(text)
    .map((l, i) => (i === 0 ? l.replace(/[ \t]+$/, "") : l.trim()))
    .join(separator);
}

export function reverseLines(text: string): string {
  return lines(text).reverse().join("\n");
}

export const LINE_OPS = {
  sortAsc: (t: string) => sortLines(t, "asc"),
  sortDesc: (t: string) => sortLines(t, "desc"),
  sortAscInsensitive: (t: string) => sortLines(t, "asc", false),
  sortNumericAsc: (t: string) => sortLinesNumeric(t, "asc"),
  sortNumericDesc: (t: string) => sortLinesNumeric(t, "desc"),
  removeDuplicates: (t: string) => removeDuplicateLines(t),
  removeConsecutiveDuplicates: (t: string) => removeDuplicateLines(t, true),
  removeEmpty: (t: string) => removeEmptyLines(t),
  trimTrailing,
  trimLeading,
  trimBoth,
  join: (t: string) => joinLines(t),
  reverse: reverseLines,
} as const;
export type LineOp = keyof typeof LINE_OPS;
