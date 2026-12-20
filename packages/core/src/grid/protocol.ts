/** Messages between the UI and the grid data worker. The worker owns the dataset; the UI pages rows. */

export type Cell = string | number | boolean | null;

export type LoadRequest =
  | { kind: "csv"; text: string; delimiter?: string; header: boolean; rowCap?: number }
  | { kind: "json"; text: string; flatten: boolean; path: (string | number)[]; lines?: boolean; rowCap?: number }
  | { kind: "table"; columns: string[]; rows: Cell[][] }
  | { kind: "env"; entries: { key: string; value: string; line: number }[] };

export interface LoadResult {
  columns: string[];
  rowCount: number;
  totalRows: number;
  /** True when parsing stopped at rowCap. */
  truncated: boolean;
  delimiter?: string;
  /** JSON: "rows" (array of records), "kv" (object), "values" (array of primitives). */
  mode?: "rows" | "kv" | "values";
  path?: (string | number)[];
  error?: string;
  parseErrors?: number;
}

export interface ColumnStats {
  column: string;
  count: number;
  nulls: number;
  distinct: number;
  numeric: boolean;
  min?: string;
  max?: string;
  sum?: number;
  mean?: number;
  top: { value: string; count: number }[];
}

export type Request =
  | { op: "load"; req: LoadRequest }
  | { op: "rows"; start: number; end: number }
  | { op: "sort"; column: number; dir: "asc" | "desc" | null }
  | { op: "filter"; filters: Record<number, string>; quick: string }
  | { op: "stats"; column: number }
  | { op: "export"; format: "csv" | "tsv"; range?: { r0: number; r1: number; c0: number; c1: number }; includeHeader: boolean }
  | { op: "cellInfo"; row: number; column: number };

export interface CellInfo {
  /** JSONPath-style breadcrumb, e.g. $.items[3].name */
  path: string;
  pathParts: (string | number)[];
  /** True when the underlying value is an object/array that can be drilled into. */
  drillable: boolean;
  value: string;
}
