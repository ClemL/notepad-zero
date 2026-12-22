import MarkdownIt from "markdown-it";
import DOMPurify from "dompurify";

type MD = InstanceType<typeof MarkdownIt>;
type CoreState = Parameters<Parameters<MD["core"]["ruler"]["push"]>[1]>[0];

export interface MarkdownOptions {
  linkWorkItems: boolean;
  organization: string;
  project: string;
}

/** Core rule: #1234 / AB#1234 in text → Azure DevOps work item link (spec §5.2). Skips code and existing links. */
function workItemPlugin(md: MD, opts: MarkdownOptions): void {
  const re = /(^|[^\w#/&])((?:AB)?#(\d{1,7}))(?![\w-])/g;
  md.core.ruler.after("inline", "ado_workitem", (state: CoreState) => {
    for (const block of state.tokens) {
      if (block.type !== "inline" || !block.children) continue;
      const out: typeof block.children = [];
      let inLink = 0;
      for (const t of block.children) {
        if (t.type === "link_open") inLink++;
        if (t.type === "link_close") inLink--;
        if (t.type !== "text" || inLink > 0 || !re.test(t.content)) { out.push(t); continue; }
        re.lastIndex = 0;
        let last = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(t.content)) !== null) {
          const start = m.index + m[1].length;
          if (start > last) { const tt = new state.Token("text", "", 0); tt.content = t.content.slice(last, start); out.push(tt); }
          const href = `https://dev.azure.com/${encodeURIComponent(opts.organization)}/${encodeURIComponent(opts.project)}/_workitems/edit/${m[3]}`;
          const open = new state.Token("link_open", "a", 1);
          open.attrs = [["href", href], ["class", "sp-workitem"], ["title", `Azure DevOps work item ${m[3]}`]];
          const txt = new state.Token("text", "", 0);
          txt.content = m[2];
          out.push(open, txt, new state.Token("link_close", "a", -1));
          last = start + m[2].length;
        }
        if (last < t.content.length) { const tt = new state.Token("text", "", 0); tt.content = t.content.slice(last); out.push(tt); }
      }
      block.children = out;
    }
  });
}

let cached: { key: string; md: MD } | null = null;

function getMd(opts: MarkdownOptions): MD {
  const key = JSON.stringify(opts);
  if (cached?.key === key) return cached.md;
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false, breaks: false });
  // GFM task lists
  md.core.ruler.after("inline", "task_lists", (state) => {
    const tokens = state.tokens;
    for (let i = 2; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.type !== "inline" || tokens[i - 1].type !== "paragraph_open" || tokens[i - 2].type !== "list_item_open") continue;
      const m = /^\[([ xX])\]\s/.exec(t.content);
      if (!m || !t.children?.length) continue;
      const first = t.children[0];
      first.content = first.content.replace(/^\[[ xX]\]\s/, "");
      const cb = new state.Token("html_inline", "", 0);
      cb.content = `<input type="checkbox" disabled${m[1] !== " " ? " checked" : ""}> `;
      t.children.unshift(cb);
      tokens[i - 2].attrJoin("class", "task-list-item");
    }
  });
  // Fences: keep raw code for Monaco colorization / Mermaid after mount.
  md.renderer.rules.fence = (tokens, idx) => {
    const t = tokens[idx];
    const lang = t.info.trim().split(/\s+/)[0] ?? "";
    const code = md.utils.escapeHtml(t.content);
    if (lang === "mermaid") return `<div class="sp-mermaid">${code}</div>`;
    return `<pre class="sp-code"><code data-lang="${md.utils.escapeHtml(lang)}">${code}</code></pre>`;
  };
  // No organization is built in: links appear once settings.json names an organization and a project.
  if (opts.linkWorkItems && opts.organization.trim() && opts.project.trim()) workItemPlugin(md, opts);
  // Tables get a wrapper class for styling.
  md.renderer.rules.table_open = () => '<table class="sp-md-table">';
  // Source line attributes for scroll sync.
  const addLine = (name: string) => {
    const orig = md.renderer.rules[name];
    md.renderer.rules[name] = (tokens, idx, options, env, self) => {
      const t = tokens[idx];
      if (t.map) t.attrSet("data-line", String(t.map[0] + 1));
      return orig ? orig(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
    };
  };
  ["paragraph_open", "heading_open", "bullet_list_open", "ordered_list_open", "blockquote_open"].forEach(addLine);
  cached = { key, md };
  return md;
}

/** Renders Markdown to sanitized HTML (DOMPurify; spec §6.2). */
export function renderMarkdown(text: string, opts: MarkdownOptions): string {
  const html = getMd(opts).render(text);
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["data-lang", "data-line", "target"],
    ADD_TAGS: ["input"],
    FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form"],
  });
}
