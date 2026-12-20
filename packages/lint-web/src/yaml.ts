import { parseAllDocuments } from "yaml";
import type { Diagnostic, WebLinter } from "./types";

/** YAML syntax lint (spec §5.3 partial: schema-aware Azure Pipelines validation is a later step). */
export function lintYaml(text: string, source = "scratchpad-yaml"): Diagnostic[] {
  const out: Diagnostic[] = [];
  const docs = parseAllDocuments(text, { prettyErrors: false });
  const list = Array.isArray(docs) ? docs : [docs];
  for (const doc of list) {
    for (const [arr, severity] of [[doc.errors, "error"], [doc.warnings, "warning"]] as const) {
      for (const e of arr) {
        const pos = e.linePos?.[0] ?? { line: 1, col: 1 };
        const end = e.linePos?.[1] ?? { line: pos.line, col: pos.col + 1 };
        out.push({ line: pos.line, col: pos.col, endLine: end.line, endCol: end.col, severity, ruleId: `YAML.${e.code}`, message: e.message.split("\n")[0], source });
      }
    }
  }
  return out;
}

export function createYamlLinter(): WebLinter {
  return { id: "web-yaml", languages: ["yaml"], lint: async (text) => lintYaml(text) };
}
