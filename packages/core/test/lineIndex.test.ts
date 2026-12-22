import { describe, expect, it } from "vitest";
import { extendLineIndex } from "../src/text/lineIndex";

const lines = (ix: { starts: Uint32Array; count: number }) => [...ix.starts.subarray(0, ix.count)];

describe("extendLineIndex", () => {
  it("indexes line starts and extends on append without rescanning", () => {
    const a = extendLineIndex(null, "ab\ncd\n", 1);
    expect(lines(a)).toEqual([0, 3, 6]);
    const b = extendLineIndex(a, "ab\ncd\nef\ng", 1);
    expect(lines(b)).toEqual([0, 3, 6, 9]);
    expect(b.scanned).toBe(10);
  });

  it("rebuilds when the generation changes or the text shrinks", () => {
    const a = extendLineIndex(null, "a\nb\nc", 1);
    expect(lines(extendLineIndex(a, "x\ny", 2))).toEqual([0, 2]);
    expect(lines(extendLineIndex(a, "a", 1))).toEqual([0]);
  });

  it("grows past its initial capacity", () => {
    const text = "x\n".repeat(5000);
    const ix = extendLineIndex(extendLineIndex(null, text.slice(0, 3000), 1), text, 1);
    expect(ix.count).toBe(5001);
    expect(ix.starts[4999]).toBe(9998);
    expect(lines(ix)).toEqual(lines(extendLineIndex(null, text, 1)));
  });
});
