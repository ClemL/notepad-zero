import { PositionMap, type Diagnostic, type WebLinter } from "./types";

/**
 * Browser PowerShell linter (spec §4.3, web column): a tokenizer pass for syntax errors
 * (unterminated strings, here-strings, block comments; unbalanced brackets) and a small rule set
 * named after the matching PSScriptAnalyzer rules so diagnostics line up with the desktop build.
 */

export const PS_ALIASES: Record<string, string> = {
  "%": "ForEach-Object", "?": "Where-Object", foreach: "ForEach-Object", where: "Where-Object",
  gci: "Get-ChildItem", ls: "Get-ChildItem", dir: "Get-ChildItem",
  cat: "Get-Content", gc: "Get-Content", type: "Get-Content",
  echo: "Write-Output", write: "Write-Output",
  cd: "Set-Location", chdir: "Set-Location", sl: "Set-Location", pwd: "Get-Location", gl: "Get-Location",
  cp: "Copy-Item", copy: "Copy-Item", cpi: "Copy-Item", mv: "Move-Item", move: "Move-Item", mi: "Move-Item",
  rm: "Remove-Item", del: "Remove-Item", erase: "Remove-Item", rd: "Remove-Item", rmdir: "Remove-Item", ri: "Remove-Item",
  ft: "Format-Table", fl: "Format-List", fw: "Format-Wide", select: "Select-Object", sort: "Sort-Object",
  measure: "Measure-Object", group: "Group-Object", iex: "Invoke-Expression", iwr: "Invoke-WebRequest", irm: "Invoke-RestMethod",
  curl: "Invoke-WebRequest", wget: "Invoke-WebRequest", gm: "Get-Member", gps: "Get-Process", ps: "Get-Process",
  kill: "Stop-Process", spps: "Stop-Process", sleep: "Start-Sleep", ni: "New-Item", gi: "Get-Item", gp: "Get-ItemProperty",
  cls: "Clear-Host", clear: "Clear-Host", gcm: "Get-Command", icm: "Invoke-Command", saps: "Start-Process", start: "Start-Process",
  tee: "Tee-Object", gal: "Get-Alias", gsv: "Get-Service", ipmo: "Import-Module", oh: "Out-Host", ogv: "Out-GridView",
  diff: "Compare-Object", compare: "Compare-Object", man: "help", h: "Get-History", r: "Invoke-History",
};

const KEYWORDS = new Set([
  "begin", "break", "catch", "class", "continue", "data", "define", "do", "dynamicparam", "else", "elseif", "end", "enum", "exit",
  "filter", "finally", "for", "foreach", "from", "function", "hidden", "if", "in", "param", "process", "return", "static", "switch",
  "throw", "trap", "try", "until", "using", "var", "while", "workflow", "parallel", "sequence", "inlinescript", "configuration",
]);

interface Bracket { ch: string; start: number; }

export interface PsScanResult {
  /** Text with comments replaced by spaces and string contents replaced by "x" (lengths preserved). */
  codeMask: string;
  /** Text with comments replaced by spaces (strings kept). */
  noComments: string;
  errors: { start: number; end: number; message: string }[];
}

export function scanPowerShell(text: string): PsScanResult {
  const n = text.length;
  const mask = text.split("");
  const noc = text.split("");
  const errors: PsScanResult["errors"] = [];
  const brackets: Bracket[] = [];
  const pairs: Record<string, string> = { ")": "(", "}": "{", "]": "[" };
  const blank = (a: number, b: number, arr: string[], ch = " ") => { for (let k = a; k < b; k++) if (arr[k] !== "\n" && arr[k] !== "\r") arr[k] = ch; };
  let i = 0;
  let atLineStart = true;
  while (i < n) {
    const c = text[i];
    if (c === "\n") { i++; atLineStart = true; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    const wasLineStart = atLineStart;
    atLineStart = false;
    if (c === "<" && text[i + 1] === "#") {
      const end = text.indexOf("#>", i + 2);
      const stop = end < 0 ? n : end + 2;
      if (end < 0) errors.push({ start: i, end: i + 2, message: "Unterminated block comment (<# without #>)." });
      blank(i, stop, mask); blank(i, stop, noc);
      i = stop; continue;
    }
    if (c === "#") {
      let e = i; while (e < n && text[e] !== "\n") e++;
      blank(i, e, mask); blank(i, e, noc);
      i = e; continue;
    }
    if (c === "`") { i += 2; continue; } // escape / line continuation
    if (c === "@" && (text[i + 1] === "'" || text[i + 1] === '"')) {
      // here-string: @' must be followed by end of line; closing '@ must start a line
      const q = text[i + 1];
      const rest = /^[ \t]*\r?\n/.exec(text.slice(i + 2, i + 200));
      if (rest) {
        const re = q === "'" ? /\r?\n'@/g : /\r?\n"@/g;
        re.lastIndex = i + 2;
        const m = re.exec(text);
        const stop = m ? m.index + m[0].length : n;
        if (!m) errors.push({ start: i, end: i + 2, message: `Unterminated here-string (@${q} needs ${q}@ at the start of a line).` });
        blank(i + 2, stop - 2, mask, "x");
        i = stop; continue;
      }
    }
    if (c === "'" || c === "\u2018" || c === "\u2019") {
      const start = i++;
      let closed = false;
      while (i < n) {
        const d = text[i];
        if (d === "'" || d === "\u2018" || d === "\u2019") { if (text[i + 1] === "'") { i += 2; continue; } i++; closed = true; break; }
        i++;
      }
      if (!closed) errors.push({ start, end: start + 1, message: "Unterminated single-quoted string." });
      blank(start + 1, closed ? i - 1 : i, mask, "x");
      continue;
    }
    if (c === '"' || c === "\u201c" || c === "\u201d") {
      const start = i++;
      let closed = false;
      let sub = 0;
      while (i < n) {
        const d = text[i];
        if (d === "`") { i += 2; continue; }
        if (d === "$" && text[i + 1] === "(") { sub++; i += 2; continue; }
        if (sub > 0 && d === ")") { sub--; i++; continue; }
        if (sub > 0 && d === "(") { sub++; i++; continue; }
        if (sub === 0 && (d === '"' || d === "\u201c" || d === "\u201d")) { if (text[i + 1] === '"') { i += 2; continue; } i++; closed = true; break; }
        i++;
      }
      if (!closed) errors.push({ start, end: start + 1, message: "Unterminated double-quoted string." });
      blank(start + 1, closed ? i - 1 : i, mask, "x");
      continue;
    }
    if (c === "(" || c === "{" || c === "[") {
      // [Type] literals still balance like brackets; fine.
      brackets.push({ ch: c, start: i });
      i++; continue;
    }
    if (c === ")" || c === "}" || c === "]") {
      const top = brackets.pop();
      if (!top) errors.push({ start: i, end: i + 1, message: `Unexpected "${c}" with no matching "${pairs[c]}".` });
      else if (top.ch !== pairs[c]) {
        errors.push({ start: i, end: i + 1, message: `"${c}" does not match "${top.ch}" opened earlier.` });
      }
      i++; continue;
    }
    void wasLineStart;
    i++;
  }
  for (const b of brackets) errors.push({ start: b.start, end: b.start + 1, message: `"${b.ch}" is never closed.` });
  return { codeMask: mask.join(""), noComments: noc.join(""), errors };
}

export function lintPowerShell(text: string, source = "scratchpad-ps"): Diagnostic[] {
  const pm = new PositionMap(text);
  const scan = scanPowerShell(text);
  const out: Diagnostic[] = scan.errors.map((e) => pm.diag(e.start, e.end, "error", "PSParseError", e.message, source));
  const code = scan.codeMask;

  // PSAvoidUsingCmdletAliases: aliases in command position.
  const cmdPos = /(^|[\n;|{(&]|\belse\b|\btry\b|\bfinally\b)([ \t]*)([%?]|[A-Za-z][\w-]*)(?=[ \t\r\n;|)}]|$)/g;
  let m: RegExpExecArray | null;
  while ((m = cmdPos.exec(code)) !== null) {
    const word = m[3];
    const start = m.index + m[1].length + m[2].length;
    const lower = word.toLowerCase();
    const full = PS_ALIASES[lower];
    if (!full) continue;
    if (KEYWORDS.has(lower)) {
      // foreach/where keywords: only aliases when piped into (| foreach { ... })
      const before = code.slice(Math.max(0, start - 50), start).trimEnd();
      if (!before.endsWith("|")) continue;
    }
    // "?" and "%" only count right after a pipe
    if ((word === "?" || word === "%") && !code.slice(Math.max(0, start - 50), start).trimEnd().endsWith("|")) continue;
    // property access like $x.sort or hashtable keys "type = " are not commands
    const after = code.slice(start + word.length, start + word.length + 3);
    if (/^\s*=[^=]/.test(after)) continue;
    out.push(pm.diag(start, start + word.length, "warning", "PSAvoidUsingCmdletAliases", `'${word}' is an alias of '${full}'. Use the full cmdlet name in scripts.`, source));
  }

  const ruleRe = (re: RegExp, sev: Diagnostic["severity"], rule: string, msg: (m: RegExpExecArray) => string, against = code) => {
    re.lastIndex = 0;
    let r: RegExpExecArray | null;
    while ((r = re.exec(against)) !== null) {
      const off = r.index + (r[1]?.length ?? 0);
      const len = (r[2] ?? r[0]).length;
      out.push(pm.diag(off, off + len, sev, rule, msg(r), source));
    }
  };

  ruleRe(/(^|[^\w-])(Write-Host)\b/gim, "warning", "PSAvoidUsingWriteHost", () => "Write-Host bypasses the pipeline. Use Write-Output, Write-Verbose or Write-Information.");
  ruleRe(/(^|[^\w-])(Invoke-Expression)\b/gim, "warning", "PSAvoidUsingInvokeExpression", () => "Invoke-Expression runs arbitrary strings as code. Avoid it, especially with external input.");

  // Hard-coded credentials. Uses the comment-free text so string contents are visible.
  const nc = scan.noComments;
  ruleRe(/(^|[^\w])(\$[\w:]*(?:password|passwd|pwd|secret|token|apikey|api_key|clientsecret|pat)\w*\s*=\s*(['"])[^'"\r\n]{3,}\3)/gim, "warning", "PSAvoidHardcodedCredentials",
    () => "Possible hard-coded credential. Load secrets from Get-Credential, SecretManagement, Key Vault or an environment variable.", nc);
  ruleRe(/(^|[^\w-])(ConvertTo-SecureString\s+(?:-String\s+)?(['"])[^'"\r\n]+\3[^\r\n|;]*-AsPlainText)/gim, "warning", "PSAvoidUsingConvertToSecureStringWithPlainText",
    () => "ConvertTo-SecureString with a literal plain-text string exposes the secret in the script.", nc);
  ruleRe(/(^|\s)(-(?:Password|ClientSecret|Secret|Token|PersonalAccessToken)\s+(['"])[^'"\r\n]+\3)/gim, "warning", "PSAvoidUsingPlainTextForPassword",
    () => "A literal secret is passed as a parameter value. Use a SecureString or PSCredential.", nc);

  return out;
}

export function createPowerShellLinter(): WebLinter {
  return { id: "web-powershell", languages: ["powershell"], lint: async (text) => lintPowerShell(text) };
}
