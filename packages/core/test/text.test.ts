import { describe, expect, it } from "vitest";
import { decode, decodeFile, detectEncoding, detectEol, encode, encodeFile, normalizeEol, isValidUtf8 } from "../src/text/encoding";
import { LINE_OPS, joinLines, sortLinesNumeric } from "../src/text/lineOps";
import { camelCase, snakeCase, titleCase, pascalCase, constantCase } from "../src/text/caseOps";
import { base64Decode, base64Encode, jsonEscape, jsonUnescape, sha256Hex, urlDecode, urlEncode, xmlPretty } from "../src/text/transforms";
import { detectLanguage } from "../src/text/language";

describe("encoding", () => {
  const sample = "Caf\u00e9 \u20ac 100 \u2014 na\u00efve";
  it("round-trips every supported encoding", () => {
    for (const enc of ["utf-8", "utf-8-bom", "utf-16le", "utf-16be", "windows-1252"] as const) {
      const bytes = encode(sample, enc);
      expect(detectEncoding(bytes)).toBe(enc);
      expect(decode(bytes, enc)).toBe(sample);
    }
  });
  it("detects UTF-16 without BOM", () => {
    const le = encode("hello world, this is text", "utf-16le").subarray(2);
    expect(detectEncoding(le)).toBe("utf-16le");
  });
  it("falls back to Windows-1252 for invalid UTF-8", () => {
    expect(detectEncoding(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("windows-1252");
    expect(decode(new Uint8Array([0x93, 0x68, 0x69, 0x94]), "windows-1252")).toBe("\u201chi\u201d");
  });
  it("rejects overlong UTF-8", () => {
    expect(isValidUtf8(new Uint8Array([0xc0, 0xaf]))).toBe(false);
    expect(isValidUtf8(new Uint8Array([0xe2, 0x82]))).toBe(false);
  });
  it("throws for characters Windows-1252 cannot hold", () => {
    expect(() => encode("\u4e2d", "windows-1252")).toThrow(/Windows-1252/);
  });
  it("detects and converts EOL", () => {
    expect(detectEol("a\r\nb\r\nc\n")).toBe("CRLF");
    expect(detectEol("a\nb\n")).toBe("LF");
    expect(detectEol("single")).toBe("CRLF");
    expect(normalizeEol("a\r\nb\nc\r", "LF")).toBe("a\nb\nc\n");
    expect(normalizeEol("a\nb", "CRLF")).toBe("a\r\nb");
  });
  it("decodeFile/encodeFile preserve encoding and EOL", () => {
    const bytes = encodeFile("x\ny\n", "utf-8-bom", "CRLF");
    const info = decodeFile(bytes);
    expect(info).toMatchObject({ encoding: "utf-8-bom", eol: "CRLF", bom: true });
    expect(info.text).toBe("x\r\ny\r\n");
  });
});

describe("line operations", () => {
  it("sorts, dedupes, trims, joins, reverses", () => {
    expect(LINE_OPS.sortAsc("b\na\nC")).toBe("C\na\nb");
    expect(LINE_OPS.sortAscInsensitive("b\na\nC")).toBe("a\nb\nC");
    expect(sortLinesNumeric("10\n9\nx\n1,000\n-2")).toBe("-2\n9\n10\n1,000\nx");
    expect(LINE_OPS.removeDuplicates("a\nb\na\nb")).toBe("a\nb");
    expect(LINE_OPS.removeEmpty("a\n\n  \nb")).toBe("a\nb");
    expect(LINE_OPS.trimTrailing("a  \n b\t")).toBe("a\n b");
    expect(joinLines("a \n  b\nc")).toBe("a b c");
    expect(LINE_OPS.reverse("1\n2\n3")).toBe("3\n2\n1");
  });
});

describe("case operations", () => {
  it("converts identifiers per line", () => {
    expect(camelCase("claim_line_id\nPharmacy NPI")).toBe("claimLineId\npharmacyNpi");
    expect(snakeCase("claimLineID")).toBe("claim_line_id");
    expect(pascalCase("claim-line id")).toBe("ClaimLineId");
    expect(constantCase("maxRetryCount")).toBe("MAX_RETRY_COUNT");
    expect(titleCase("the QUICK brown-fox")).toBe("The Quick Brown-Fox");
  });
});

describe("transforms", () => {
  it("base64/url/json/xml/sha256", async () => {
    expect(base64Decode(base64Encode("h\u00e9llo"))).toBe("h\u00e9llo");
    expect(urlDecode(urlEncode("a b&c=d"))).toBe("a b&c=d");
    expect(jsonEscape('say "hi"\n')).toBe('say \\"hi\\"\\n');
    expect(jsonUnescape('say \\"hi\\"\\n')).toBe('say "hi"\n');
    expect(xmlPretty("<a><b>1</b><c/></a>")).toBe("<a>\n  <b>1</b>\n  <c/>\n</a>");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("language detection", () => {
  it("by extension and content", () => {
    expect(detectLanguage("proc.SQL")).toBe("sql");
    expect(detectLanguage("Deploy.ps1")).toBe("powershell");
    expect(detectLanguage(".env.local")).toBe("env");
    expect(detectLanguage("data.jsonl")).toBe("jsonl");
    expect(detectLanguage("new 1", '{"a": [1,2]}')).toBe("json");
    expect(detectLanguage("new 1", "param(\n  [string]$Name\n)\nWrite-Output $Name")).toBe("powershell");
    expect(detectLanguage("new 1", "SELECT a\nFROM dbo.t\nGO")).toBe("sql");
    expect(detectLanguage("new 1", "ISA*00*          *00*")).toBe("x12");
    expect(detectLanguage("new 1", "id,name\n1,a\n2,b")).toBe("csv");
  });
});
