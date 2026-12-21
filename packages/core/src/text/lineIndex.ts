export interface LineIndex {
  generation: number;
  /** Length of text already scanned. */
  scanned: number;
  /** Line start offsets; only the first `count` entries are used (capacity grows by doubling). */
  starts: Uint32Array;
  count: number;
}

/** Builds a line-start index, or extends `prev` when the text only grew within the same generation. */
export function extendLineIndex(prev: LineIndex | null, text: string, generation: number): LineIndex {
  let ix = prev;
  if (!ix || ix.generation !== generation || text.length < ix.scanned) {
    ix = { generation, scanned: 0, starts: new Uint32Array(1024), count: 1 };
  }
  let { starts, count } = ix;
  let i = ix.scanned - 1;
  while ((i = text.indexOf("\n", i + 1)) !== -1) {
    if (count === starts.length) {
      const grown = new Uint32Array(starts.length * 2);
      grown.set(starts);
      starts = grown;
    }
    starts[count++] = i + 1;
  }
  return { generation, scanned: text.length, starts, count };
}
