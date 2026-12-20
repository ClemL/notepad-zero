import { describe, expect, it } from "vitest";
import { lintJson, lintJsonLines, isJsoncFile } from "../src/json";
import { lintCsv, sniffDelimiter } from "../src/csv";
import { parseEnv, isSecretName } from "../src/env";
import { lintMarkdown } from "../src/markdown";
import { lintYaml } from "../src/yaml";

describe("JSON", () => {
  it("reports errors with positions and duplicate keys", () => {
    expect(lintJson('{"a": 1,}', { allowComments: false }).map((d) => d.ruleId)).toEqual(["JSON.PropertyNameExpected"]);
    expect(lintJson('{"a": 1,}', { allowComments: true })).toEqual([]);
    expect(lintJson('// c\n{"a":1}', { allowComments: false })[0].ruleId).toBe("JSON.InvalidCommentToken");
    const dup = lintJson('{"a":1,\n "a":2}', { allowComments: false });
    expect(dup.map((d) => [d.ruleId, d.line])).toEqual([["JSON.DuplicateKey", 2]]);
    expect(isJsoncFile("C:/x/tsconfig.json")).toBe(true);
  });
  it("validates JSON Lines per line", () => {
    expect(lintJsonLines('{"a":1}\n{bad}\n').map((d) => d.line)).toEqual([2]);
  });
});

describe("CSV", () => {
  it("sniffs delimiters", () => {
    expect(sniffDelimiter("a;b;c\n1;2;3\n")).toBe(";");
    expect(sniffDelimiter("a\tb\n1\t2\n")).toBe("\t");
    expect(sniffDelimiter('a,b\n"x,y",2\n')).toBe(",");
    expect(sniffDelimiter("a|b|c\n1|2|3")).toBe("|");
  });
  it("finds ragged rows and unclosed quotes", () => {
    expect(lintCsv("a,b,c\n1,2,3\n4,5\n", "x.csv").map((d) => [d.ruleId, d.line])).toEqual([["CSV.RaggedRow", 3]]);
    expect(lintCsv('a,b\n"x\ny",2\n', "x.csv")).toEqual([]);
    expect(lintCsv('a,b\n"x,2\n', "x.csv").map((d) => d.ruleId)).toEqual(["CSV.UnclosedQuote"]);
  });
});

describe(".env", () => {
  it("parses and lints", () => {
    const { entries, diagnostics } = parseEnv('A=1\nexport B="two words"\nA=3\n1BAD=x\nC=has space\nD="open\nE = 5\n');
    expect(entries.map((e) => e.key)).toContain("B");
    expect(entries.find((e) => e.key === "B")!.value).toBe("two words");
    expect(diagnostics.map((d) => d.ruleId).sort()).toEqual(["ENV.DuplicateKey", "ENV.InvalidName", "ENV.SpaceAroundEquals", "ENV.UnquotedSpaces", "ENV.UnterminatedQuote"].sort());
  });
  it("supports multi-line double-quoted values", () => {
    const { entries, diagnostics } = parseEnv('KEY="line1\nline2"\nNEXT=1');
    expect(diagnostics).toEqual([]);
    expect(entries[0].value).toBe("line1\nline2");
    expect(entries[1].key).toBe("NEXT");
  });
  it("detects secret names", () => {
    expect(["AZDO_PAT", "GITHUB_TOKEN", "API_KEY", "DB_PASSWORD", "ClientSecret"].every(isSecretName)).toBe(true);
    expect(["PATH", "HOME", "TEMP"].some(isSecretName)).toBe(false);
  });
});

describe("Markdown + YAML", () => {
  it("markdown rules", () => {
    expect(lintMarkdown("# A\n### B\n![](x.png)\n```\ncode\n```\n# C").map((d) => d.ruleId)).toEqual(["MD001", "MD045", "MD040", "MD025"]);
  });
  it("yaml errors", () => {
    expect(lintYaml("a: 1\nb: [1, 2\n").length).toBeGreaterThan(0);
    expect(lintYaml("trigger:\n  - main\npool:\n  vmImage: windows-latest\n")).toEqual([]);
  });
});
