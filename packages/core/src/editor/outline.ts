/** Document outline (spec §4.7, P1): functions, SQL modules, Markdown headings. Regex-based and fast. */

export interface OutlineSymbol {
  name: string;
  line: number;
  endLine?: number;
  kind: "function" | "heading" | "class" | "table" | "procedure";
  level?: number;
  detail?: string;
}

export function extractSymbols(text: string, language: string): OutlineSymbol[] {
  const lines = text.split("\n");
  const out: OutlineSymbol[] = [];
  const push = (s: OutlineSymbol) => { if (out.length < 5000) out.push(s); };
  switch (language) {
    case "markdown": {
      let fence = false;
      lines.forEach((l, i) => {
        if (/^\s{0,3}(```|~~~)/.test(l)) fence = !fence;
        if (fence) return;
        const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l);
        if (m) push({ name: m[2], line: i + 1, kind: "heading", level: m[1].length });
      });
      break;
    }
    case "sql":
      lines.forEach((l, i) => {
        const m = /^\s*(?:CREATE|ALTER|CREATE\s+OR\s+ALTER)\s+(PROC(?:EDURE)?|FUNCTION|VIEW|TRIGGER|TABLE|TYPE|SCHEMA|INDEX|SYNONYM)\s+([^\s(]+)/i.exec(l);
        if (m) {
          const k = m[1].toUpperCase();
          push({ name: m[2], line: i + 1, kind: k === "TABLE" || k === "TYPE" ? "table" : "procedure", detail: k.startsWith("PROC") ? "PROCEDURE" : k });
        }
      });
      break;
    case "powershell":
      lines.forEach((l, i) => {
        const m = /^\s*(function|filter|workflow|class|enum|configuration)\s+([\w-:.]+)/i.exec(l);
        if (m) push({ name: m[2], line: i + 1, kind: /class|enum/i.test(m[1]) ? "class" : "function", detail: m[1].toLowerCase() });
      });
      break;
    case "javascript":
    case "typescript":
      lines.forEach((l, i) => {
        const m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?\s+(\w+)|class\s+(\w+)|(?:const|let)\s+(\w+)\s*=\s*(?:async\s+)?(?:\([^)]*\)|\w+)\s*=>|interface\s+(\w+)|type\s+(\w+)\s*=)/.exec(l);
        if (m) {
          const name = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5];
          push({ name, line: i + 1, kind: m[2] || m[4] || m[5] ? "class" : "function" });
        }
      });
      break;
    case "csharp":
      lines.forEach((l, i) => {
        const c = /^\s*(?:(?:public|private|internal|protected|static|sealed|abstract|partial|file)\s+)*(class|record|struct|interface|enum)\s+(\w+)/.exec(l);
        if (c) { push({ name: c[2], line: i + 1, kind: "class", detail: c[1] }); return; }
        const m = /^\s*(?:(?:public|private|internal|protected|static|virtual|override|async|abstract|sealed|extern|new)\s+)+[\w<>[\],.? ]+\s+(\w+)\s*\(/.exec(l);
        if (m && !/\b(if|while|for|foreach|switch|return|new)\b/.test(m[1])) push({ name: m[1], line: i + 1, kind: "function" });
      });
      break;
    case "python":
      lines.forEach((l, i) => {
        const m = /^\s*(def|class)\s+(\w+)/.exec(l);
        if (m) push({ name: m[2], line: i + 1, kind: m[1] === "class" ? "class" : "function" });
      });
      break;
    case "yaml":
      lines.forEach((l, i) => {
        const m = /^([A-Za-z_][\w-]*):/.exec(l);
        if (m) push({ name: m[1], line: i + 1, kind: "heading", level: 1 });
        const j = /^\s*-\s*(job|stage|deployment|template|task|script|pwsh|powershell):\s*(.+)$/.exec(l);
        if (j) push({ name: `${j[1]}: ${j[2]}`.slice(0, 80), line: i + 1, kind: "function", level: 2 });
      });
      break;
  }
  return out;
}
