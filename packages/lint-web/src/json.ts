import { parse, printParseErrorCode, visit, type ParseError } from "jsonc-parser";
import { PositionMap, type Diagnostic, type WebLinter } from "./types";

export interface JsonLintOptions { allowComments: boolean; }

/** Files that conventionally allow comments and trailing commas. */
export function isJsoncFile(uri: string): boolean {
  return /\.jsonc$|(^|[\\/])(tsconfig[^\\/]*|jsconfig[^\\/]*|settings|launch|tasks|keybindings|extensions|devcontainer|\.eslintrc|scratchpad\.lint)\.json$/i.test(uri);
}

export function lintJson(text: string, opts: JsonLintOptions, source = "scratchpad-json"): Diagnostic[] {
  const pm = new PositionMap(text);
  const errors: ParseError[] = [];
  parse(text, errors, { allowTrailingComma: opts.allowComments, disallowComments: !opts.allowComments, allowEmptyContent: true });
  const seenOffsets = new Set<number>();
  const unique = errors.filter((e) => (seenOffsets.has(e.offset) ? false : (seenOffsets.add(e.offset), true)));
  const out: Diagnostic[] = unique.map((e) => pm.diag(e.offset, e.offset + Math.max(1, e.length), "error", `JSON.${printParseErrorCode(e.error)}`, describe(e), source));
  // Duplicate keys (valid JSON per RFC 8259 but almost always a mistake).
  const stack: Map<string, number>[] = [];
  visit(text, {
    onObjectBegin: () => { stack.push(new Map()); },
    onObjectEnd: () => { stack.pop(); },
    onObjectProperty: (prop, offset, length) => {
      const seen = stack[stack.length - 1];
      if (!seen) return;
      if (seen.has(prop)) out.push(pm.diag(offset, offset + length, "warning", "JSON.DuplicateKey", `Duplicate key "${prop}"; the last value wins.`, source));
      else seen.set(prop, offset);
    },
  }, { allowTrailingComma: opts.allowComments, disallowComments: !opts.allowComments });
  return out;
}

function describe(e: ParseError): string {
  const code = printParseErrorCode(e.error);
  const msgs: Record<string, string> = {
    InvalidSymbol: "Invalid symbol.", InvalidNumberFormat: "Invalid number format.", PropertyNameExpected: "Property name expected (keys must be double-quoted).",
    ValueExpected: "Value expected.", ColonExpected: "Colon expected.", CommaExpected: "Comma expected.", CloseBraceExpected: "Closing brace } expected.",
    CloseBracketExpected: "Closing bracket ] expected.", EndOfFileExpected: "End of file expected (extra content after the root value).",
    InvalidCommentToken: "Comments are not allowed in strict JSON. Enable 'JSON with comments' or rename to .jsonc.",
    UnexpectedEndOfComment: "Unterminated comment.", UnexpectedEndOfString: "Unterminated string.", UnexpectedEndOfNumber: "Unexpected end of number.",
    InvalidUnicode: "Invalid unicode escape.", InvalidEscapeCharacter: "Invalid escape character.", InvalidCharacter: "Invalid character (control characters must be escaped).",
  };
  return msgs[code] ?? code;
}

export function lintJsonLines(text: string, source = "scratchpad-json"): Diagnostic[] {
  const out: Diagnostic[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length && out.length < 500; i++) {
    const l = lines[i].replace(/\r$/, "");
    if (!l.trim()) continue;
    try { JSON.parse(l); }
    catch (e) { out.push({ line: i + 1, col: 1, endLine: i + 1, endCol: l.length + 1, severity: "error", ruleId: "JSONL.InvalidLine", message: `Line is not valid JSON: ${(e as Error).message}`, source }); }
  }
  return out;
}

export function createJsonLinter(getAllowComments: () => boolean = () => false): WebLinter {
  return {
    id: "web-json",
    languages: ["json", "jsonl"],
    lint: async (text, uri) => (/\.(jsonl|ndjson)$/i.test(uri) ? lintJsonLines(text) : lintJson(text, { allowComments: getAllowComments() || isJsoncFile(uri) })),
    format: async (text, uri) => {
      const errors: ParseError[] = [];
      const v = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
      if (errors.length && !isJsoncFile(uri)) throw new Error("Cannot format: the document has JSON errors.");
      return JSON.stringify(v, null, 2) + "\n";
    },
  };
}
