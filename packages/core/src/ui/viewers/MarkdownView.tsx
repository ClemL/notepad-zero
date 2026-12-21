import { useEffect, useMemo, useRef } from "react";
import { useApp, useController } from "../hooks";
import { renderMarkdown } from "../../viewers/markdown";
import type { Tab } from "../../session/store";

let mermaidId = 0;

export function MarkdownView({ text, tab }: { text: string; tab: Tab }) {
  const c = useController();
  const ado = useApp((s) => s.settings.azureDevOps);
  const theme = useApp((s) => s.shownTheme);
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(text, { linkWorkItems: ado.linkWorkItems, organization: ado.organization, project: ado.project }), [text, ado]);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    let cancelled = false;
    // Syntax-highlight code fences with Monaco's colorizer (no extra highlighter dependency).
    root.querySelectorAll<HTMLElement>("code[data-lang]").forEach((el) => {
      const lang = el.dataset.lang;
      if (!lang) return;
      const known = c.monaco.languages.getLanguages().find((l) => l.id === lang || l.aliases?.some((a) => a.toLowerCase() === lang.toLowerCase()) || l.extensions?.includes(`.${lang}`));
      if (!known) return;
      void c.monaco.editor.colorize(el.textContent ?? "", known.id, { tabSize: 4 }).then((h) => { if (!cancelled) el.innerHTML = h; });
    });
    // Relative images resolve against the file's folder (desktop).
    if (tab.fileRef && c.platform.resolveResource) {
      root.querySelectorAll<HTMLImageElement>("img[src]").forEach((img) => {
        const src = img.getAttribute("src") ?? "";
        if (/^(https?:|data:|blob:|asset:)/i.test(src)) return;
        void c.platform.resolveResource!(tab.fileRef!, decodeURIComponent(src)).then((u) => { if (u && !cancelled) img.src = u; });
      });
    }
    // Links open externally.
    root.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
      if (/^https?:/i.test(a.href)) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
    });
    // Mermaid (lazy-loaded, strict security level: no click handlers or HTML labels).
    const blocks = [...root.querySelectorAll<HTMLElement>(".sp-mermaid")];
    if (blocks.length) {
      void import("mermaid").then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: theme === "dark" || theme === "oled" ? "dark" : "default" });
        for (const b of blocks) {
          if (cancelled) return;
          try {
            const { svg } = await mermaid.render(`sp-mermaid-${++mermaidId}`, b.textContent ?? "");
            b.innerHTML = svg;
          } catch (e) {
            b.innerHTML = `<pre class="sp-error">Mermaid: ${String((e as Error).message ?? e).replace(/</g, "&lt;")}</pre>`;
          }
        }
      });
    }
    return () => { cancelled = true; };
  }, [html, c, tab.fileRef, theme]);

  return <div ref={ref} className="sp-markdown sp-scroll-sync" dangerouslySetInnerHTML={{ __html: html }} />;
}
