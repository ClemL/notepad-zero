import { useState } from "react";
import { hasPreview } from "../../text/language";
import type { ViewMode } from "../../providers";
import { useApp, useController } from "../hooks";
import { MenuBar } from "../MenuBar";
import { TabBar } from "../TabBar";
import { Icon, type IconName } from "./Icon";
import { shownLayout, shownViewMode, viewLabels } from "../../settings/layout";
import { OpenFiles } from "./OpenFiles";

const useActiveTab = () => useApp((s) => s.tabs.find((t) => t.id === s.activeId));

/** Whether the active tab shows the Markdown toolbar, which then holds the view switch too. */
export function useMarkdownBar(): boolean {
  return useApp((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeId);
    return tab?.kind === "text" && tab.language === "markdown" && !tab.needsPermission && s.settings.markdownLayout === "write" && shownLayout(s) !== "folded";
  });
}

/** Text, Both or the rendering, in the words that fit the file: Write/Both/Read, Text/Both/Grid. */
export function ViewSwitch() {
  const c = useController();
  const tab = useActiveTab();
  if (!tab || (tab.kind !== "text" && tab.kind !== "large") || !hasPreview(tab.language)) return null;
  const labels = viewLabels(tab.language);
  const modes: ViewMode[] = tab.kind === "large" ? ["edit", "preview"] : ["edit", "split", "preview"];
  return (
    <div className="sp-switch" role="group" aria-label="View">
      {modes.map((m) => (
        <button key={m} className="sp-btn" aria-pressed={tab.viewMode === m} onClick={() => c.setViewMode(m)}>{labels[m]}</button>
      ))}
    </div>
  );
}

/** Runs a command and leaves the keyboard, the selection and a phone's on-screen keyboard where they were. */
function CommandButton({ id, icon, label, text }: { id: string; icon: IconName; label: string; text?: boolean }) {
  const c = useController();
  return (
    <button
      className={text ? "sp-btn sp-tool" : "sp-icon-btn sp-tool"}
      aria-label={label}
      title={c.commands.withKey(label, id)}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => void c.commands.execute(id)}
    >
      <Icon name={icon} />{text && <span>{label}</span>}
    </button>
  );
}

/** Document list: the open files down the left side, in place of the menu and tab bars. */
export function FileList() {
  const [filter, setFilter] = useState("");
  return (
    <aside className="sp-filelist" aria-label="Open files">
      <MenuBar slim><strong className="sp-filelist-title">Scratchpad</strong><CommandButton id="file.new" icon="plus" label="New" /></MenuBar>
      <div className="sp-filelist-filter">
        <input className="sp-input" type="search" placeholder="Filter open files" aria-label="Filter open files" value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setFilter(""); }} />
      </div>
      <OpenFiles filter={filter} />
      <div className="sp-filelist-foot"><CommandButton id="file.open" icon="doc" label="Open file" text /></div>
    </aside>
  );
}

/** Document list: the active file's name and state, above it. */
export function DocHeader() {
  const c = useController();
  const tab = useActiveTab();
  const problems = useApp((s) => (s.activeId ? s.diagnostics[s.activeId]?.length ?? 0 : 0));
  const markdownBar = useMarkdownBar();
  if (!tab) return null;
  return (
    <header className="sp-dochead">
      <h1 title={tab.fileRef?.path ?? tab.title}>{tab.title}</h1>
      <span className="muted">{tab.readOnly ? "Read-only" : tab.dirty ? "Unsaved changes" : ""}</span>
      <span className="sp-status-spacer" />
      {!markdownBar && <ViewSwitch />}
      {problems > 0 && (
        <button className="sp-btn" title={c.commands.withKey("Problems", "view.problems")} onClick={() => c.showPanel("problems", true)}>
          {problems === 1 ? "1 problem" : `${problems} problems`}
        </button>
      )}
      <CommandButton id="file.save" icon="save" label="Save" text />
    </header>
  );
}

/** Text and grid: the menus, the tabs and the view switch in one row. */
export function DataHeader() {
  const markdownBar = useMarkdownBar();
  return <MenuBar slim><TabBar />{!markdownBar && <ViewSwitch />}</MenuBar>;
}

/** Folded: the file's name opens the list of files. */
export function FoldedHeader() {
  const c = useController();
  const tab = useActiveTab();
  const canPreview = !!tab && (tab.kind === "text" || tab.kind === "large") && hasPreview(tab.language);
  const reading = !!tab && shownViewMode(tab, true) === "preview";
  const labels = viewLabels(tab?.language ?? "");
  const next = reading ? labels.edit : labels.preview;
  return (
    <MenuBar slim>
      <button className="sp-menu-btn sp-folded-file" aria-haspopup="dialog" title="Open files" onClick={() => c.store.setState({ filesOpen: true })}>
        <span className="sp-folded-name">{tab?.title ?? "Scratchpad"}</span>
        {tab?.dirty && <span className="sp-file-dot" role="img" aria-label="Unsaved changes" />}
        <span aria-hidden="true">▾</span>
      </button>
      {canPreview && (
        <button className="sp-icon-btn sp-tool" aria-label={next} title={c.commands.withKey(next, "view.togglePreview")} onClick={() => c.setViewMode(reading ? "edit" : "preview")}>
          <Icon name={reading ? "pen" : "eye"} />
        </button>
      )}
      <CommandButton id="edit.undo" icon="undo" label="Undo" />
      <CommandButton id="file.save" icon="save" label="Save" />
    </MenuBar>
  );
}

const KEYS: { label: string; name: string; text: string; back?: number }[] = [
  { label: "#", name: "number sign", text: "#" },
  { label: "-", name: "hyphen", text: "-" },
  { label: "[ ]", name: "task box", text: "[ ] " },
  { label: "|", name: "vertical bar", text: "|" },
  { label: "`", name: "backtick", text: "`" },
  { label: "{ }", name: "braces", text: "{}", back: 1 },
  { label: "<", name: "less than", text: "<" },
  { label: "/", name: "slash", text: "/" },
];

/** Folded: the characters a phone's keyboard hides behind its symbol pages. */
export function KeyRow() {
  const c = useController();
  const shown = useApp((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeId);
    return shownLayout(s) === "folded" && tab?.kind === "text" && !tab.readOnly && !tab.needsPermission && shownViewMode(tab, true) === "edit";
  });
  if (!shown) return null;
  return (
    <div className="sp-keyrow" role="toolbar" aria-label="Insert a character">
      {KEYS.map((k) => (
        <button key={k.label} className="sp-btn mono" aria-label={`Insert ${k.name}`} onMouseDown={(e) => e.preventDefault()} onClick={() => c.insertText(k.text, k.back)}>{k.label}</button>
      ))}
    </div>
  );
}

/** Write and read: the Markdown toolbar under the text and its rendering. */
export function MarkdownBar() {
  if (!useMarkdownBar()) return null;
  return (
    <div className="sp-mdbar" role="toolbar" aria-label="Markdown">
      <CommandButton id="edit.undo" icon="undo" label="Undo" text />
      <CommandButton id="edit.redo" icon="redo" label="Redo" text />
      <CommandButton id="search.find" icon="find" label="Find" text />
      <CommandButton id="markdown.task" icon="task" label="Task" text />
      <CommandButton id="markdown.table" icon="table" label="Table" text />
      <CommandButton id="edit.copyAll" icon="copy" label="Copy" text />
      <CommandButton id="file.save" icon="save" label="Save" text />
      <CommandButton id="view.palette" icon="more" label="More" text />
      <span className="sp-status-spacer" />
      <ViewSwitch />
    </div>
  );
}
