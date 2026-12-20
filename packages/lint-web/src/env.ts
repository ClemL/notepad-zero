import type { Diagnostic, WebLinter } from "./types";

export interface EnvEntry { key: string; value: string; line: number; quoted: boolean; exported: boolean; }

/** Parses a .env file (dotenv conventions: KEY=VALUE, optional `export `, quotes, # comments). */
export function parseEnv(text: string): { entries: EnvEntry[]; diagnostics: Diagnostic[] } {
  const entries: EnvEntry[] = [];
  const diagnostics: Diagnostic[] = [];
  const src = "scratchpad-env";
  const lines = text.split("\n");
  const firstSeen = new Map<string, number>();
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, "");
    const ln = i + 1;
    const t = raw.trim();
    if (!t || t.startsWith("#")) continue;
    const m = /^(\s*)(export\s+)?([^=\s]*)(\s*)=(\s*)(.*)$/.exec(raw);
    if (!m) {
      diagnostics.push({ line: ln, col: 1, endLine: ln, endCol: raw.length + 1, severity: "error", ruleId: "ENV.MissingEquals", message: "Expected KEY=VALUE.", source: src });
      continue;
    }
    const [, lead, exp, key, spBefore, spAfter, rest] = m;
    const keyCol = lead.length + (exp?.length ?? 0) + 1;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      const sev = /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) ? "warning" : "error";
      diagnostics.push({ line: ln, col: keyCol, endLine: ln, endCol: keyCol + Math.max(1, key.length), severity: sev, ruleId: "ENV.InvalidName", message: key ? `"${key}" is not a portable variable name (use letters, digits and underscores; do not start with a digit).` : "Missing variable name.", source: src });
    }
    if (spBefore || spAfter) {
      diagnostics.push({ line: ln, col: keyCol + key.length, endLine: ln, endCol: keyCol + key.length + spBefore.length + 1 + spAfter.length, severity: "info", ruleId: "ENV.SpaceAroundEquals", message: "Spaces around '=' are not accepted by every loader (e.g. shell `source`).", source: src });
    }
    let value = rest;
    let quoted = false;
    const valueCol = raw.length - rest.length + 1;
    const q = rest[0];
    if (q === '"' || q === "'" || q === "`") {
      const close = rest.indexOf(q, 1);
      let closeIdx = close;
      if (q === '"') { closeIdx = -1; for (let k = 1; k < rest.length; k++) { if (rest[k] === "\\") { k++; continue; } if (rest[k] === '"') { closeIdx = k; break; } } }
      if (closeIdx < 0) {
        // dotenv allows multi-line double-quoted values; look ahead.
        let found = false;
        if (q === '"') {
          for (let j = i + 1; j < lines.length; j++) { if (/(^|[^\\])"\s*(#.*)?$/.test(lines[j].replace(/\r$/, ""))) { found = true; value = [rest.slice(1), ...lines.slice(i + 1, j), lines[j].replace(/"\s*(#.*)?\r?$/, "")].join("\n"); i = j; break; } }
        }
        if (!found) diagnostics.push({ line: ln, col: valueCol, endLine: ln, endCol: valueCol + 1, severity: "error", ruleId: "ENV.UnterminatedQuote", message: `Quoted value is never closed (${q}).`, source: src });
      } else {
        value = rest.slice(1, closeIdx);
        const trailing = rest.slice(closeIdx + 1).trim();
        if (trailing && !trailing.startsWith("#")) diagnostics.push({ line: ln, col: valueCol + closeIdx + 1, endLine: ln, endCol: raw.length + 1, severity: "warning", ruleId: "ENV.TrailingContent", message: "Unexpected content after the closing quote.", source: src });
      }
      quoted = true;
    } else {
      value = rest.replace(/\s+#.*$/, "").trimEnd();
      if (/\s/.test(value)) diagnostics.push({ line: ln, col: valueCol, endLine: ln, endCol: valueCol + value.length, severity: "warning", ruleId: "ENV.UnquotedSpaces", message: "Value contains spaces but is not quoted; wrap it in double quotes.", source: src });
    }
    if (key) {
      const prev = firstSeen.get(key);
      if (prev !== undefined) diagnostics.push({ line: ln, col: keyCol, endLine: ln, endCol: keyCol + key.length, severity: "warning", ruleId: "ENV.DuplicateKey", message: `Duplicate key "${key}" (first defined on line ${prev}). Loaders disagree on which value wins.`, source: src });
      else firstSeen.set(key, ln);
    }
    entries.push({ key, value, line: ln, quoted, exported: !!exp });
  }
  return { entries, diagnostics };
}

export function createEnvLinter(): WebLinter {
  return { id: "web-env", languages: ["env"], lint: async (text) => parseEnv(text).diagnostics };
}

/** Secret-looking variable names (spec §4.6): *PAT*, *TOKEN*, *KEY*, *SECRET*, *PASSWORD*. */
export function isSecretName(name: string): boolean {
  return /PAT|TOKEN|KEY|SECRET|PASSWORD|PASSWD|PWD|CONNECTIONSTRING|CONN_STR|CREDENTIAL/i.test(name) && !/^(PATH|PATHEXT|PSModulePath)$/i.test(name);
}
