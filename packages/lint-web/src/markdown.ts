import type { Diagnostic, WebLinter } from "./types";

/** A few markdownlint-equivalent rules (ids match markdownlint). Off-able in settings. */
export function lintMarkdown(text: string, source = "scratchpad-md"): Diagnostic[] {
  const out: Diagnostic[] = [];
  const lines = text.split("\n");
  let inFence = false;
  let fenceMarker = "";
  let prevLevel = 0;
  const h1s: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].replace(/\r$/, "");
    const ln = i + 1;
    const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(l);
    if (fence) {
      if (!inFence) {
        inFence = true; fenceMarker = fence[1][0];
        if (!fence[2].trim()) out.push({ line: ln, col: 1, endLine: ln, endCol: l.length + 1, severity: "info", ruleId: "MD040", message: "Fenced code block has no language; add one for syntax highlighting.", source });
      } else if (fence[1][0] === fenceMarker) inFence = false;
      continue;
    }
    if (inFence) continue;
    const h = /^\s{0,3}(#{1,6})\s+\S/.exec(l);
    if (h) {
      const level = h[1].length;
      if (prevLevel && level > prevLevel + 1) out.push({ line: ln, col: 1, endLine: ln, endCol: l.length + 1, severity: "info", ruleId: "MD001", message: `Heading level jumps from H${prevLevel} to H${level}.`, source });
      if (level === 1) h1s.push(ln);
      prevLevel = level;
    }
    const imgRe = /!\[\]\(([^)]*)\)/g;
    let m: RegExpExecArray | null;
    while ((m = imgRe.exec(l)) !== null) out.push({ line: ln, col: m.index + 1, endLine: ln, endCol: m.index + m[0].length + 1, severity: "info", ruleId: "MD045", message: "Image has no alt text.", source });
  }
  for (const ln of h1s.slice(1)) out.push({ line: ln, col: 1, endLine: ln, endCol: 2, severity: "info", ruleId: "MD025", message: "Multiple top-level (H1) headings in one document.", source });
  return out;
}

export function createMarkdownLinter(): WebLinter {
  return { id: "web-markdown", languages: ["markdown"], lint: async (text) => lintMarkdown(text) };
}
