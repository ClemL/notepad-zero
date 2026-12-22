import { describe, expect, it } from "vitest";
import Papa from "papaparse";
import { applyLineOps, CsvDocument, detectQuoteStyle, replaceField, scanRecords, splitRawRecord } from "../src/grid/csvEdit";

const parse = (t: string, d = ",") => Papa.parse<string[]>(t, { delimiter: d, skipEmptyLines: "greedy" }).data;

describe("scanRecords", () => {
  it("matches PapaParse record boundaries, including quoted newlines and blank lines", () => {
    const text = 'id,note\n1,"two\nlines"\n\n2,"a ""q"""\n , \n3,x';
    const recs = scanRecords(text, ",");
    expect(recs.length).toBe(parse(text).length);
    expect(recs.map((r) => [r.line, r.lines])).toEqual([[0, 1], [1, 2], [4, 1], [6, 1]]);
    expect(text.slice(recs[1].start, recs[1].end)).toBe('1,"two\nlines"');
  });

  it("respects a limit", () => {
    expect(scanRecords("a\nb\nc\n", ",", 2)).toHaveLength(2);
  });
});

describe("fields", () => {
  it("keeps raw text and quoting per field", () => {
    expect(splitRawRecord('1,"a,b","",x', ",")).toEqual([
      { raw: "1", quoted: false }, { raw: '"a,b"', quoted: true }, { raw: '""', quoted: true }, { raw: "x", quoted: false },
    ]);
    expect(splitRawRecord("a;b;", ";").map((f) => f.raw)).toEqual(["a", "b", ""]);
  });

  it("rewrites only the edited field", () => {
    expect(replaceField('1,"Acme, Inc.",  spaced  ,"q"', 3, "new", ",", "minimal")).toBe('1,"Acme, Inc.",  spaced  ,"new"');
    expect(replaceField("1,plain", 1, 'has "quote"', ",", "minimal")).toBe('1,"has ""quote"""');
    expect(replaceField("1,plain", 1, "a,b", ",", "minimal")).toBe('1,"a,b"');
    expect(replaceField("1", 3, "x", ",", "minimal")).toBe("1,,,x");
    expect(replaceField("1\tb", 1, "c", "\t", "minimal")).toBe("1\tc");
  });

  it("detects quote-all files", () => {
    const t = '"a","b"\n"1","2"\n"3",""';
    expect(detectQuoteStyle(t, scanRecords(t, ","), ",")).toBe("all");
    const m = 'a,b\n1,"x,y"';
    expect(detectQuoteStyle(m, scanRecords(m, ","), ",")).toBe("minimal");
  });
});

describe("CsvDocument edits", () => {
  const src = 'id,name,note\r\n'.replace(/\r/g, "") + '1,Ann,"multi\nline"\n2,"Bob, Jr.",ok\n3,Cy,last\n';

  it("edits a cell, keeping every other byte, and tracks line shifts", () => {
    const doc = CsvDocument.parse(src, ",", true);
    let text = src;
    text = applyLineOps(text, [doc.editCell(0, 2, "now one line")]);
    expect(text).toBe('id,name,note\n1,Ann,"now one line"\n2,"Bob, Jr.",ok\n3,Cy,last\n');
    // Row 2 moved up one line; editing it must hit the right line.
    text = applyLineOps(text, [doc.editCell(2, 1, "Cy2")]);
    expect(text).toBe('id,name,note\n1,Ann,"now one line"\n2,"Bob, Jr.",ok\n3,Cy2,last\n');
    // Growing a record to two lines shifts later records down.
    text = applyLineOps(text, [doc.editCell(1, 2, "a\nb")]);
    text = applyLineOps(text, [doc.editCell(2, 0, "33")]);
    expect(text).toBe('id,name,note\n1,Ann,"now one line"\n2,"Bob, Jr.","a\nb"\n33,Cy2,last\n');
    expect(parse(text)).toEqual([["id", "name", "note"], ["1", "Ann", "now one line"], ["2", "Bob, Jr.", "a\nb"], ["33", "Cy2", "last"]]);
  });

  it("adds rows in the file's quoting style", () => {
    const doc = CsvDocument.parse('"a","b"\n"1","2"\n', ",", true);
    const text = applyLineOps('"a","b"\n"1","2"\n', [doc.addRow(["3", "x"])]);
    expect(text).toBe('"a","b"\n"1","2"\n"3","x"\n');
    const empty = CsvDocument.parse("a,b", ",", true);
    expect(applyLineOps("a,b", [empty.addRow(["", ""])])).toBe("a,b\n,");
  });

  it("deletes rows, merging consecutive ones so ops never overlap", () => {
    const doc = CsvDocument.parse(src, ",", true);
    const ops = doc.deleteRows([2, 0, 1]);
    expect(ops).toHaveLength(1);
    expect(applyLineOps(src, ops)).toBe("id,name,note\n");
    const doc2 = CsvDocument.parse("h\na\nb\nc\nd", ",", true);
    let t = applyLineOps("h\na\nb\nc\nd", doc2.deleteRows([0, 2]));
    expect(t).toBe("h\nb\nd");
    t = applyLineOps(t, [doc2.editCell(1, 0, "D")]);
    expect(t).toBe("h\nb\nD");
    t = applyLineOps(t, doc2.deleteRows([1]));
    expect(t).toBe("h\nb");
  });
});

describe("CsvDocument.renameColumn", () => {
  it("rewrites only the header and shifts records when the header grows", async () => {
    const { CsvDocument, applyLineOps } = await import("../src/grid/csvEdit");
    const text = "id,name\n1,a\n2,b\n";
    const doc = CsvDocument.parse(text, ",", true);
    const op = doc.renameColumn(1, "full\nname");
    const after = applyLineOps(text, [op]);
    expect(after).toBe('id,"full\nname"\n1,a\n2,b\n');
    expect(applyLineOps(after, [doc.editCell(1, 1, "B")])).toBe('id,"full\nname"\n1,a\n2,B\n');
  });

  it("refuses when there is no header row", async () => {
    const { CsvDocument } = await import("../src/grid/csvEdit");
    expect(() => CsvDocument.parse("1,a\n", ",", false).renameColumn(0, "x")).toThrow(/no header/);
  });
});
