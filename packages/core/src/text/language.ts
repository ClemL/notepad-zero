/** Language detection by extension, then content (spec §4.7). Ids are Monaco language ids plus "env" and "csv". */

const BY_EXT: Record<string, string> = {
  sql: "sql", ps1: "powershell", psm1: "powershell", psd1: "powershell",
  json: "json", jsonc: "json", jsonl: "jsonl", ndjson: "jsonl", geojson: "json",
  csv: "csv", tsv: "tsv", tab: "tsv", psv: "csv",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  env: "env",
  yml: "yaml", yaml: "yaml",
  xml: "xml", config: "xml", csproj: "xml", props: "xml", targets: "xml", resx: "xml", xaml: "xml", svg: "xml", nuspec: "xml",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  cs: "csharp", csx: "csharp", html: "html", htm: "html", css: "css", scss: "scss", less: "less",
  py: "python", rs: "rust", go: "go", java: "java", kt: "kotlin", rb: "ruby", php: "php",
  sh: "shell", bash: "shell", zsh: "shell", bat: "bat", cmd: "bat", ini: "ini", toml: "ini", cfg: "ini",
  log: "log", txt: "plaintext", text: "plaintext",
  dockerfile: "dockerfile", bicep: "bicep", tf: "hcl", hcl: "hcl", graphql: "graphql", gql: "graphql",
  edi: "x12", x12: "x12", "834": "x12", "835": "x12", "837": "x12",
};

export const LANGUAGE_LABELS: Record<string, string> = {
  plaintext: "Plain Text", sql: "T-SQL", powershell: "PowerShell", json: "JSON", jsonl: "JSON Lines", csv: "CSV", tsv: "TSV",
  markdown: "Markdown", env: ".env", yaml: "YAML", xml: "XML", javascript: "JavaScript", typescript: "TypeScript",
  csharp: "C#", html: "HTML", css: "CSS", python: "Python", shell: "Shell", bat: "Batch", ini: "INI", log: "Log",
  rust: "Rust", go: "Go", java: "Java", dockerfile: "Dockerfile", bicep: "Bicep", x12: "X12 / EDI",
};

export function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  const lower = base.toLowerCase();
  if (lower === "dockerfile") return "dockerfile";
  if (lower === ".env" || lower.startsWith(".env.") || lower.endsWith(".env")) return "env";
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? lower.slice(dot + 1) : "";
}

export function detectLanguage(name: string, content?: string): string {
  const ext = extensionOf(name);
  if (ext && BY_EXT[ext]) return BY_EXT[ext];
  if (content) return detectLanguageFromContent(content);
  return "plaintext";
}

export function detectLanguageFromContent(content: string): string {
  const head = content.slice(0, 4000);
  const trimmed = head.trimStart();
  if (/^ISA[*|^~]/.test(trimmed)) return "x12";
  if (/^[[{]/.test(trimmed)) {
    try { JSON.parse(content.length < 2_000_000 ? content : "x"); return "json"; } catch { /* fallthrough */ }
    if (/^\{.*\}\s*\n\s*\{/s.test(trimmed)) return "jsonl";
  }
  if (/^<\?xml|^<[a-zA-Z][\w:-]*[\s>]/.test(trimmed)) return /^<!doctype html|^<html/i.test(trimmed) ? "html" : "xml";
  if (/^#!.*\b(pwsh|powershell)\b/.test(trimmed)) return "powershell";
  if (/^#!.*\b(bash|sh|zsh)\b/.test(trimmed)) return "shell";
  if (/^\s*(param\s*\(|\[CmdletBinding|function\s+[\w-]+\s*\{|Import-Module|Set-StrictMode|\$ErrorActionPreference)/im.test(head)) return "powershell";
  if (/\b(Get|Set|New|Remove|Invoke|Write)-[A-Z]\w+/.test(head) && /\$\w+/.test(head)) return "powershell";
  if (/^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DECLARE|USE|WITH|SET\s+(NOCOUNT|ANSI)|EXEC|BEGIN\s+TRAN)\b/im.test(head) && /\b(FROM|TABLE|PROCEDURE|GO|INTO|WHERE|VIEW)\b/i.test(head)) return "sql";
  if (/^#{1,6}\s+\S/m.test(head) && (/\n#{1,6}\s/.test(head) || /\[[^\]]+\]\([^)]+\)/.test(head) || /^```/m.test(head))) return "markdown";
  if (/^[A-Za-z_][A-Za-z0-9_]*=.*$/m.test(head) && head.split("\n").filter((l) => l.trim() && !l.startsWith("#")).every((l) => /^\s*(export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=/.test(l))) return "env";
  if (/^[\w-]+:\s*(\S.*)?$/m.test(head) && /^(\s{2,}|- )\S/m.test(head) && !/[;{}]\s*$/m.test(head)) return "yaml";
  const firstLines = head.split("\n").slice(0, 5).filter(Boolean);
  if (firstLines.length >= 2) {
    for (const d of [",", "\t", ";", "|"]) {
      const counts = firstLines.map((l) => l.split(d).length - 1);
      if (counts[0] >= 1 && counts.every((c) => c === counts[0])) return d === "\t" ? "tsv" : "csv";
    }
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/m.test(head) || /\b(ERROR|WARN|INFO|DEBUG)\b/.test(head)) return "log";
  return "plaintext";
}

/** Languages that have a Preview mode (spec §4.5). */
export function hasPreview(language: string): boolean {
  return ["markdown", "json", "jsonl", "csv", "tsv", "env", "x12"].includes(language);
}

/** Monaco has no csv/tsv/env/jsonl/log/x12 languages; map to the closest registered one (custom ones are registered in editor/monacoSetup). */
export function monacoLanguageFor(language: string): string {
  return language;
}
