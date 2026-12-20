import { describe, expect, it } from "vitest";
import { buildRegex, compileReplacement, countMatches, findMatches, matchesFilter, replaceAllInText } from "../src/search/replaceEngine";

const q = (pattern: string, o: Partial<{ isRegex: boolean; matchCase: boolean; wholeWord: boolean }> = {}) => ({ pattern, isRegex: false, matchCase: false, wholeWord: false, ...o });

describe("replace engine", () => {
  it("literal replace does not interpret $", () => {
    expect(replaceAllInText("a.b.c", q("."), "$1")).toEqual({ text: "a$1b$1c", count: 2 });
  });
  it("regex replace supports $1, \\1, \\n, $<name>", () => {
    expect(replaceAllInText("John Smith", q("(\\w+) (\\w+)", { isRegex: true }), "$2, $1").text).toBe("Smith, John");
    expect(replaceAllInText("John Smith", q("(\\w+) (\\w+)", { isRegex: true }), "\\2\\n\\1").text).toBe("Smith\nJohn");
    expect(replaceAllInText("2026-12-20", q("(?<y>\\d+)-(?<m>\\d+)-(?<d>\\d+)", { isRegex: true }), "$<m>/$<d>/$<y>").text).toBe("12/20/2026");
    expect(replaceAllInText("a,b", q(",", { isRegex: true }), "\\t").text).toBe("a\tb");
    expect(replaceAllInText("x", q("x", { isRegex: true }), "$$&").text).toBe("$&");
  });
  it("whole word and case", () => {
    expect(countMatches("cat catalog Cat", q("cat", { wholeWord: true }))).toBe(2);
    expect(countMatches("cat catalog Cat", q("cat", { wholeWord: true, matchCase: true }))).toBe(1);
    expect(countMatches("$x $xy", q("$x", { wholeWord: true }))).toBe(1);
  });
  it("finds matches with 1-based line/column", () => {
    const m = findMatches("a\nbXb\nX", q("x"));
    expect(m.map((x) => [x.line, x.column, x.lineText])).toEqual([[2, 2, "bXb"], [3, 1, "X"]]);
  });
  it("skips empty matches in bulk replace and does not hang", () => {
    expect(replaceAllInText("abc", q("x*", { isRegex: true }), "-")).toEqual({ text: "abc", count: 0 });
    expect(findMatches("abc", q("^", { isRegex: true }))).toEqual([]);
  });
  it("multiline anchors work per line", () => {
    expect(replaceAllInText("a  \nb \n", q("\\s+$", { isRegex: true }), "").text).toBe("a\nb\n".replace(/\n$/, "") + "\n".slice(0, 0) || "a\nb");
  });
  it("reports invalid patterns", () => {
    expect(() => buildRegex(q("(", { isRegex: true }))).toThrow();
  });
  it("compileReplacement literal mode", () => {
    expect(compileReplacement("$1\\n", false)("x")).toBe("$1\\n");
  });
  it("filters", () => {
    expect(matchesFilter("src/a.sql", "*.sql;*.ps1")).toBe(true);
    expect(matchesFilter("src/a.cs", "*.sql;*.ps1")).toBe(false);
    expect(matchesFilter("node_modules/x/a.sql", "*.sql", "node_modules/**")).toBe(false);
    expect(matchesFilter("a.txt", "")).toBe(true);
  });
});
