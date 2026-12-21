import { describe, expect, it } from "vitest";
import { LineBreakNormalizer } from "../src/text/tail";
import { createStreamDecoder } from "../src/text/encoding";

describe("LineBreakNormalizer", () => {
  it("joins a CRLF split across chunks into one line break", () => {
    const n = new LineBreakNormalizer();
    expect(n.push("a\r")).toBe("a");
    expect(n.push("\nb\r\nc")).toBe("\nb\nc");
  });

  it("treats a held CR followed by text as a line break", () => {
    const n = new LineBreakNormalizer();
    expect(n.push("x\r")).toBe("x");
    expect(n.push("y")).toBe("\ny");
    expect(n.push("z\r")).toBe("z");
    expect(n.flush()).toBe("\n");
    expect(n.flush()).toBe("");
  });

  it("reset drops a held CR", () => {
    const n = new LineBreakNormalizer();
    n.push("a\r");
    n.reset();
    expect(n.push("\nb")).toBe("\nb");
  });
});

describe("createStreamDecoder", () => {
  it("keeps a UTF-8 sequence split across reads", () => {
    const bytes = new TextEncoder().encode("é€");
    const d = createStreamDecoder("utf-8");
    expect(d(bytes.subarray(0, 1)) + d(bytes.subarray(1, 3)) + d(bytes.subarray(3))).toBe("é€");
  });

  it("decodes UTF-16 LE and Windows-1252 chunks", () => {
    const d16 = createStreamDecoder("utf-16le");
    expect(d16(new Uint8Array([0x41, 0x00, 0x42])) + d16(new Uint8Array([0x00]))).toBe("AB");
    expect(createStreamDecoder("windows-1252")(new Uint8Array([0x80, 0x41]))).toBe("€A");
  });
});
