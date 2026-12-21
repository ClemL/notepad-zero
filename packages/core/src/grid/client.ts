import type { Cell, CellInfo, ColumnStats, EditResult, LoadRequest, LoadResult, Request } from "./protocol";
import DataWorker from "./dataWorker?worker";

/** Promise wrapper around one grid data worker. One worker per open grid view. */
export class GridClient {
  private readonly worker: Worker;
  private seq = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker = new DataWorker();
    this.worker.onmessage = (ev: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>) => {
      const p = this.pending.get(ev.data.id);
      if (!p) return;
      this.pending.delete(ev.data.id);
      if (ev.data.ok) p.resolve(ev.data.result);
      else p.reject(new Error(ev.data.error));
    };
  }

  private call<T>(msg: Request): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker.postMessage({ id, msg });
    });
  }

  load(req: LoadRequest): Promise<LoadResult> { return this.call({ op: "load", req }); }
  rows(start: number, end: number): Promise<Cell[][]> { return this.call({ op: "rows", start, end }); }
  sort(column: number, dir: "asc" | "desc" | null): Promise<number> { return this.call({ op: "sort", column, dir }); }
  filter(filters: Record<number, string>, quick: string): Promise<number> { return this.call({ op: "filter", filters, quick }); }
  stats(column: number): Promise<ColumnStats> { return this.call({ op: "stats", column }); }
  export(format: "csv" | "tsv", range?: { r0: number; r1: number; c0: number; c1: number }, includeHeader = true): Promise<string> {
    return this.call({ op: "export", format, range, includeHeader });
  }
  cellInfo(row: number, column: number): Promise<CellInfo> { return this.call({ op: "cellInfo", row, column }); }
  /** CSV write-back: `row` values are view indices. */
  editCells(cells: { row: number; column: number; value: string }[]): Promise<EditResult> { return this.call({ op: "editCells", cells }); }
  addRow(): Promise<EditResult> { return this.call({ op: "addRow" }); }
  renameColumn(column: number, name: string): Promise<EditResult> { return this.call({ op: "renameColumn", column, name }); }
  deleteRows(rows: number[]): Promise<EditResult> { return this.call({ op: "deleteRows", rows }); }

  dispose(): void {
    this.worker.terminate();
    for (const p of this.pending.values()) p.reject(new Error("Grid closed"));
    this.pending.clear();
  }
}
