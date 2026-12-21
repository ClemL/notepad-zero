/** PATH editing helpers (spec §4.6). Pure functions, unit-tested. */

export function splitPath(value: string): string[] {
  return value.split(";").map((s) => s.trim()).filter((s) => s.length > 0);
}

export function joinPath(entries: string[]): string {
  return entries.map((e) => e.trim()).filter(Boolean).join(";");
}

/** Normalizes for duplicate detection: case-insensitive, trailing slashes removed, quotes stripped. */
export function normalizeEntry(e: string): string {
  return e.trim().replace(/^"(.*)"$/, "$1").replace(/[\\/]+$/, "").toLowerCase();
}

export interface PathEntryInfo {
  value: string;
  duplicateWithin: boolean;
  duplicateInOther: boolean;
}

export function analyzePath(entries: string[], otherScopeEntries: string[]): PathEntryInfo[] {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(normalizeEntry(e), (counts.get(normalizeEntry(e)) ?? 0) + 1);
  const other = new Set(otherScopeEntries.map(normalizeEntry));
  return entries.map((value) => ({
    value,
    duplicateWithin: (counts.get(normalizeEntry(value)) ?? 0) > 1,
    duplicateInOther: other.has(normalizeEntry(value)),
  }));
}

/** A value that references %VAR% must stay REG_EXPAND_SZ or the reference stops expanding. */
export function requiredKind(value: string, current: "REG_SZ" | "REG_EXPAND_SZ"): "REG_SZ" | "REG_EXPAND_SZ" {
  return /%[^%\s]+%/.test(value) ? "REG_EXPAND_SZ" : current;
}

/** Expands %VAR% using a lookup (Windows semantics: unknown variables are left as-is; names are case-insensitive). */
export function expandWith(value: string, lookup: Record<string, string>): string {
  const lower = new Map(Object.entries(lookup).map(([k, v]) => [k.toLowerCase(), v]));
  return value.replace(/%([^%\s]+)%/g, (m, name: string) => lower.get(name.toLowerCase()) ?? m);
}
