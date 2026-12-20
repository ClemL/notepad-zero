import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";
import { extractSymbols } from "./outline";

let initialized = false;

/** One-time Monaco setup: workers, extra languages, outline providers. */
export function setupMonaco(): typeof monaco {
  if (initialized) return monaco;
  initialized = true;
  (self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
    getWorker(_id: string, label: string) {
      if (label === "json") return new JsonWorker();
      if (label === "css" || label === "scss" || label === "less") return new CssWorker();
      if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
      if (label === "typescript" || label === "javascript") return new TsWorker();
      return new EditorWorker();
    },
  };

  // Our JSON linter reports parse errors and duplicate keys; avoid double markers from Monaco's JSON worker.
  monaco.json?.jsonDefaults?.setDiagnosticsOptions({ validate: false, allowComments: true });

  monaco.languages.register({ id: "env", extensions: [".env"], aliases: [".env", "dotenv"] });
  monaco.languages.setMonarchTokensProvider("env", {
    tokenizer: {
      root: [
        [/^\s*#.*$/, "comment"],
        [/^(\s*)(export)(\s+)/, ["", "keyword", ""]],
        [/^\s*[A-Za-z_][\w.-]*(?=\s*=)/, "variable"],
        [/=/, "delimiter"],
        [/"([^"\\]|\\.)*"?/, "string"],
        [/'[^']*'?/, "string"],
        [/\$\{?[A-Za-z_]\w*\}?/, "variable.predefined"],
        [/\s#.*$/, "comment"],
      ],
    },
  });

  for (const [id, delim] of [["csv", ","], ["tsv", "\t"]] as const) {
    monaco.languages.register({ id, extensions: [`.${id}`], aliases: [id.toUpperCase()] });
    const d = delim === "\t" ? "\\t" : delim;
    monaco.languages.setMonarchTokensProvider(id, {
      tokenizer: {
        root: [
          [/"([^"]|"")*"?/, "string"],
          [new RegExp(d), "delimiter"],
          [/-?\d+(\.\d+)?(?=[,\t;|\r\n]|$)/, "number"],
        ],
      },
    });
  }

  monaco.languages.register({ id: "jsonl", extensions: [".jsonl", ".ndjson"], aliases: ["JSON Lines"] });
  monaco.languages.setMonarchTokensProvider("jsonl", {
    tokenizer: {
      root: [
        [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "type"],
        [/"(?:[^"\\]|\\.)*"/, "string"],
        [/-?\d+(\.\d+)?([eE][+-]?\d+)?/, "number"],
        [/\b(true|false|null)\b/, "keyword"],
        [/[{}[\],:]/, "delimiter"],
      ],
    },
  });

  monaco.languages.register({ id: "log", extensions: [".log"], aliases: ["Log"] });
  monaco.languages.setMonarchTokensProvider("log", {
    tokenizer: {
      root: [
        [/\b(ERROR|FATAL|FAIL(ED|URE)?|EXCEPTION|CRITICAL)\b/i, "invalid"],
        [/\b(WARN(ING)?)\b/i, "keyword"],
        [/\b(INFO|NOTICE)\b/i, "type"],
        [/\b(DEBUG|TRACE|VERBOSE)\b/i, "comment"],
        [/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}([.,]\d+)?(Z|[+-]\d{2}:?\d{2})?/, "number"],
        [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i, "variable"],
        [/"[^"]*"/, "string"],
      ],
    },
  });

  monaco.languages.register({ id: "x12", extensions: [".edi", ".x12"], aliases: ["X12 / EDI"] });
  monaco.languages.setMonarchTokensProvider("x12", {
    tokenizer: {
      root: [
        [/^(ISA|GS|ST|SE|GE|IEA)(?=[*|^])/, "keyword"],
        [/^[A-Z][A-Z0-9]{1,2}(?=[*|^])/, "type"],
        [/[*|^]/, "delimiter"],
        [/[~:]/, "delimiter.bracket"],
        [/\d+(\.\d+)?/, "number"],
      ],
    },
  });

  const symbolLanguages = ["sql", "powershell", "markdown", "javascript", "typescript", "csharp", "python", "yaml"];
  for (const lang of symbolLanguages) {
    monaco.languages.registerDocumentSymbolProvider(lang, {
      provideDocumentSymbols(model) {
        return extractSymbols(model.getValue(), lang).map((s) => {
          const range = new monaco.Range(s.line, 1, s.endLine ?? s.line, model.getLineMaxColumn(s.endLine ?? s.line));
          return {
            name: s.name,
            detail: s.detail ?? "",
            kind: s.kind === "heading" ? monaco.languages.SymbolKind.String : s.kind === "class" ? monaco.languages.SymbolKind.Class : s.kind === "table" ? monaco.languages.SymbolKind.Struct : monaco.languages.SymbolKind.Function,
            tags: [],
            range,
            selectionRange: new monaco.Range(s.line, 1, s.line, model.getLineMaxColumn(s.line)),
          };
        });
      },
    });
  }
  return monaco;
}

export { monaco };
