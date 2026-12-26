/** Messages between the UI and the grid data worker. The worker owns the dataset; the UI pages rows. */
import type { LineOp } from "./csvEdit";

export type Cell = string | number | boolean | null;

export type LoadRequest =
  | { kind: "csv"; text: string; delimiter?: string; header: boolean; rowCap?: number; keepView?: boolean }
  | { kind: "json"; text: string; flatten: boolean; path: (string | number)[]; lines?: boolean; rowCap?: number; keepView?: boolean }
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
  /** keepView was honored: the previous sort and filters still apply (same columns), and rowCount reflects them. */
  viewKept?: boolean;
  /** CSV only: cells can be edited and written back to the text. */
  editable?: boolean;
  /** CSV only: why editing is unavailable. */
  editBlocked?: string;
}

export interface EditResult {
  ops: LineOp[];
  rowCount: number;
  /** View index of an added row. */
  viewRow?: number;
  /** Column names after a rename. */
  columns?: string[];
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
  | { op: "cellInfo"; row: number; column: number }
  | { op: "editCells"; cells: { row: number; column: number; value: string }[] }
  | { op: "renameColumn"; column: number; name: string } | { op: "addRow" }
  | { op: "deleteRows"; rows: number[] };

export interface CellInfo {
  /** JSONPath-style breadcrumb, e.g. $.items[3].name */
  path: string;
  pathParts: (string | number)[];
  /** True when the underlying value is an object/array that can be drilled into. */
  drillable: boolean;
  value: string;
  /** The 1-based lines of the text the cell comes from; missing when they could not be matched. */
  lines?: { from: number; to: number };
}
