import type { Command } from "./registry";
import { BUTTON_SIZES, DENSITIES, HEADERS, isDark, LAYOUTS, MARKDOWN_LAYOUTS, SMALL_LAYOUTS, TEXT_SIZES, THEMES } from "../settings/display";
import type { EditorController } from "../editor/controller";
import { LINE_OPS, type LineOp } from "../text/lineOps";
import { CASE_OPS, type CaseOp } from "../text/caseOps";
import { TRANSFORMS } from "../text/transforms";
import { ALL_ENCODINGS, ENCODING_LABELS } from "../text/encoding";
import { LANGUAGE_LABELS } from "../text/language";
import { formatX12 } from "../viewers/x12";
import { REGEX_HELP } from "../editor/regexHelp";

export interface EditorCommand extends Command {
  /** Only runs from a keybinding when the Monaco editor has focus. */
  editorOnly?: boolean;
}

const LINE_OP_TITLES: Record<LineOp, string> = {
  sortAsc: "Sort Lines Ascending",
  sortDesc: "Sort Lines Descending",
  sortAscInsensitive: "Sort Lines Ascending (Ignore Case)",
  sortNumericAsc: "Sort Lines as Numbers Ascending",
  sortNumericDesc: "Sort Lines as Numbers Descending",
  removeDuplicates: "Remove Duplicate Lines",
  removeConsecutiveDuplicates: "Remove Consecutive Duplicate Lines",
  removeEmpty: "Remove Empty Lines",
  trimTrailing: "Trim Trailing Whitespace",
  trimLeading: "Trim Leading Whitespace",
  trimBoth: "Trim Leading and Trailing Whitespace",
  join: "Join Lines",
  reverse: "Reverse Line Order",
};

const CASE_TITLES: Record<CaseOp, string> = {
  upper: "UPPERCASE",
  lower: "lowercase",
  titleCase: "Title Case",
  sentenceCase: "Sentence case",
  invertCase: "iNVERT cASE",
  camelCase: "camelCase",
  pascalCase: "PascalCase",
  snakeCase: "snake_case",
  kebabCase: "kebab-case",
  constantCase: "CONSTANT_CASE",
};

export function builtinCommands(c: EditorController): EditorCommand[] {
  const cmds: EditorCommand[] = [
    // ---------------------------------------------------------------- File
    { id: "file.new", title: "New", category: "File", keys: ["ctrl+n", "alt+n"], menu: { id: "file", group: 1, order: 1 }, run: () => c.newUntitled() },
    { id: "file.open", title: "Open…", category: "File", keys: ["ctrl+o"], menu: { id: "file", group: 1, order: 2 }, run: () => c.open() },
    { id: "file.openFolder", title: "Open Folder…", category: "File", menu: { id: "file", group: 1, order: 3 }, when: () => !!c.platform.fs.pickFolder, run: () => c.pickFolder() },
    { id: "file.openRecent", title: "Open Recent…", category: "File", keys: ["ctrl+alt+r"], menu: { id: "file", group: 1, order: 4 }, run: () => c.openRecent() },
    { id: "file.save", title: "Save", category: "File", keys: ["ctrl+s"], menu: { id: "file", group: 2, order: 1 }, run: () => c.save() },
    { id: "file.saveAs", title: "Save As…", category: "File", keys: ["ctrl+alt+s"], menu: { id: "file", group: 2, order: 2 }, run: () => c.saveAs() },
    { id: "file.saveAll", title: "Save All", category: "File", keys: ["ctrl+shift+s"], menu: { id: "file", group: 2, order: 3 }, run: () => c.saveAll() },
    { id: "file.reload", title: "Reload from Disk", category: "File", menu: { id: "file", group: 2, order: 4 }, run: () => c.reload() },
    { id: "file.grantAccess", title: "Grant Access to Restored Files", category: "File", menu: { id: "file", group: 2, order: 5 }, when: () => c.state.tabs.some((t) => t.needsPermission), run: () => c.grantAllAccess() },
    { id: "file.close", title: "Close Tab", category: "File", keys: ["ctrl+w", "ctrl+f4"], menu: { id: "file", group: 3, order: 1 }, run: () => c.closeTab() },
    { id: "file.closeOthers", title: "Close Other Tabs", category: "File", menu: { id: "file", group: 3, order: 2 }, run: () => c.closeOthers() },
    { id: "file.closeAll", title: "Close All Tabs", category: "File", menu: { id: "file", group: 3, order: 3 }, run: () => c.closeAll() },
    { id: "file.settings", title: "Settings (JSON)", category: "File", keys: ["ctrl+,"], menu: { id: "file", group: 4, order: 1 }, run: () => c.openSettings() },
    { id: "env.open", title: "Environment Variables", category: "Tools", menu: { id: "tools", group: 1, order: 1 }, when: () => !!c.platform.env, run: () => c.openEnvironment() },

    // ---------------------------------------------------------------- Edit
    { id: "edit.undo", title: "Undo", category: "Edit", hint: ["ctrl+z"], menu: { id: "edit", group: 0, order: 1 }, run: () => undo(c, false) },
    { id: "edit.redo", title: "Redo", category: "Edit", hint: ["ctrl+y", "ctrl+shift+z"], menu: { id: "edit", group: 0, order: 2 }, run: () => undo(c, true) },
    { id: "edit.copyAll", title: "Copy Selection or Whole File", category: "Edit", menu: { id: "edit", group: 0, order: 3 }, run: () => c.copyAll() },
    { id: "markdown.task", title: "Markdown: Add or Tick a Task", category: "Edit", menu: { id: "edit", group: 5, order: 1 }, when: () => c.activeTab?.language === "markdown", run: () => c.toggleTask() },
    { id: "markdown.table", title: "Markdown: Insert a Table", category: "Edit", menu: { id: "edit", group: 5, order: 2 }, when: () => c.activeTab?.language === "markdown", run: () => c.insertTable() },
    { id: "edit.duplicateLine", title: "Duplicate Line", category: "Edit", keys: ["ctrl+d"], editorOnly: true, menu: { id: "edit", group: 1, order: 1 }, run: () => c.triggerEditorAction("editor.action.copyLinesDownAction") },
    { id: "edit.deleteLine", title: "Delete Line", category: "Edit", hint: ["ctrl+shift+k"], editorOnly: true, menu: { id: "edit", group: 1, order: 2 }, run: () => c.triggerEditorAction("editor.action.deleteLines") },
    { id: "edit.moveLineUp", title: "Move Line Up", category: "Edit", hint: ["alt+arrowup"], menu: { id: "edit", group: 1, order: 3 }, run: () => c.triggerEditorAction("editor.action.moveLinesUpAction") },
    { id: "edit.moveLineDown", title: "Move Line Down", category: "Edit", hint: ["alt+arrowdown"], menu: { id: "edit", group: 1, order: 4 }, run: () => c.triggerEditorAction("editor.action.moveLinesDownAction") },
    { id: "edit.joinLines", title: "Join Lines", category: "Edit", keys: ["ctrl+j"], editorOnly: true, menu: { id: "edit", group: 2, order: 99 }, run: () => c.transformText(LINE_OPS.join, { wholeLines: true }) },
    { id: "edit.toggleComment", title: "Toggle Comment", category: "Edit", hint: ["ctrl+/"], menu: { id: "edit", group: 1, order: 5 }, run: () => c.triggerEditorAction("editor.action.commentLine") },
    { id: "edit.columnSelect", title: "Column Selection Mode (or Alt+Drag / Alt+Shift+Arrows)", category: "Edit", menu: { id: "edit", group: 1, order: 6 }, run: () => {
      const ed = c.activeEditor;
      if (!ed) return;
      const on = !ed.getOption(c.monaco.editor.EditorOption.columnSelection);
      ed.updateOptions({ columnSelection: on });
      c.toast(`Column selection ${on ? "on" : "off"}.`);
    } },
    { id: "edit.formatDocument", title: "Format Document", category: "Edit", keys: ["shift+alt+f"], editorOnly: true, menu: { id: "edit", group: 4, order: 1 }, run: () => c.formatDocument() },
    { id: "edit.foldAll", title: "Fold All", category: "View", menu: { id: "view", group: 5, order: 1 }, run: () => c.triggerEditorAction("editor.foldAll") },
    { id: "edit.unfoldAll", title: "Unfold All", category: "View", menu: { id: "view", group: 5, order: 2 }, run: () => c.triggerEditorAction("editor.unfoldAll") },

    // ---------------------------------------------------------------- Search
    { id: "search.find", title: "Find", category: "Search", hint: ["ctrl+f"], menu: { id: "search", group: 1, order: 1 }, run: () => c.triggerEditorAction("actions.find") },
    { id: "search.replace", title: "Replace", category: "Search", hint: ["ctrl+h"], menu: { id: "search", group: 1, order: 2 }, run: () => c.triggerEditorAction("editor.action.startFindReplaceAction") },
    { id: "search.findInFiles", title: "Find in Files…", category: "Search", keys: ["ctrl+shift+f"], global: true, menu: { id: "search", group: 1, order: 3 }, run: () => {
      const sel = c.activeEditor?.getModel() && c.activeEditor.getSelection();
      const text = sel && !sel.isEmpty() ? c.activeEditor!.getModel()!.getValueInRange(sel) : "";
      c.store.setState((s) => ({ findInFilesOpen: true, search: { ...s.search, scope: c.platform.search && (s.search.root || s.folderRoot) ? s.search.scope : "openTabs", query: text && !text.includes("\n") ? { ...s.search.query, pattern: text } : s.search.query } }));
      c.showPanel("search");
    } },
    { id: "search.replaceInTabs", title: "Replace All in All Open Tabs…", category: "Search", keys: ["ctrl+shift+h"], global: true, menu: { id: "search", group: 1, order: 4 }, run: () => c.showPanel("replaceTabs") },
    { id: "search.gotoLine", title: "Go to Line…", category: "Search", hint: ["ctrl+g"], menu: { id: "search", group: 2, order: 1 }, run: () => c.triggerEditorAction("editor.action.gotoLine") },
    { id: "search.gotoSymbol", title: "Go to Symbol…", category: "Search", hint: ["ctrl+shift+o"], menu: { id: "search", group: 2, order: 2 }, run: () => c.triggerEditorAction("editor.action.quickOutline") },
    { id: "search.selectAllOccurrences", title: "Select All Occurrences", category: "Search", hint: ["ctrl+shift+l"], menu: { id: "search", group: 2, order: 3 }, run: () => c.triggerEditorAction("editor.action.selectHighlights") },
    { id: "search.countMatches", title: "Count Occurrences of Selection", category: "Search", menu: { id: "search", group: 2, order: 4 }, run: () => {
      const ed = c.activeEditor;
      const model = ed?.getModel();
      const sel = ed?.getSelection();
      if (!model || !sel) return;
      const word = sel.isEmpty() ? model.getWordAtPosition(sel.getPosition())?.word : model.getValueInRange(sel);
      if (!word) { c.toast("Select text or place the cursor on a word."); return; }
      c.toast(`"${word.slice(0, 40)}": ${model.findMatches(word, false, false, true, null, false).length} occurrence(s).`);
    } },
    { id: "bookmark.toggle", title: "Toggle Bookmark", category: "Search", keys: ["ctrl+f2"], menu: { id: "search", group: 3, order: 1 }, run: () => c.bookmarks.toggle() },
    { id: "bookmark.next", title: "Next Bookmark", category: "Search", keys: ["f2"], menu: { id: "search", group: 3, order: 2 }, run: () => c.bookmarks.next(1) },
    { id: "bookmark.prev", title: "Previous Bookmark", category: "Search", keys: ["shift+f2"], menu: { id: "search", group: 3, order: 3 }, run: () => c.bookmarks.next(-1) },
    { id: "bookmark.markAll", title: "Mark All (Bookmark Lines with Selection)", category: "Search", menu: { id: "search", group: 3, order: 4 }, run: () => {
      const ed = c.activeEditor;
      const model = ed?.getModel();
      const sel = ed?.getSelection();
      const term = model && sel ? (sel.isEmpty() ? model.getWordAtPosition(sel.getPosition())?.word : model.getValueInRange(sel)) : undefined;
      if (!term) { c.toast("Select the text to mark."); return; }
      c.toast(`Marked ${c.bookmarks.markAll(term, { matchCase: true })} occurrence(s).`);
    } },
    { id: "bookmark.copyLines", title: "Copy Bookmarked Lines", category: "Search", menu: { id: "search", group: 3, order: 5 }, run: () => navigator.clipboard.writeText(c.bookmarks.bookmarkedText()) },
    { id: "bookmark.removeLines", title: "Remove Bookmarked Lines", category: "Search", menu: { id: "search", group: 3, order: 6 }, run: () => c.bookmarks.removeBookmarkedLines() },
    { id: "bookmark.clear", title: "Clear All Bookmarks", category: "Search", menu: { id: "search", group: 3, order: 7 }, run: () => c.bookmarks.clear() },

    // ---------------------------------------------------------------- View
    { id: "view.palette", title: "Command Palette…", category: "View", keys: ["ctrl+shift+p"], global: true, menu: { id: "view", group: 1, order: 1 }, run: () => showPalette(c) },
    { id: "view.togglePreview", title: "Toggle Preview (Edit / Preview / Split)", category: "View", keys: ["ctrl+shift+v"], global: true, menu: { id: "view", group: 1, order: 2 }, run: () => c.cycleViewMode() },
    { id: "view.split", title: "Split Editor (Clone Tab)", category: "View", keys: ["ctrl+\\"], menu: { id: "view", group: 1, order: 3 }, run: () => c.toggleSplit() },
    { id: "view.compare", title: "Compare with Tab…", category: "View", keys: ["alt+d"], menu: { id: "view", group: 1, order: 4 }, run: () => c.compareWith() },
    { id: "view.tail", title: "Tail Mode (Follow File)", category: "View", menu: { id: "view", group: 1, order: 5 }, when: () => c.canTail() || c.isTailing(), run: () => c.toggleTail() },
    { id: "view.files", title: "Switch File…", category: "View", menu: { id: "view", group: 1, order: 6 }, run: () => c.store.setState({ filesOpen: true }) },
    { id: "view.nextTab", title: "Next Tab", category: "View", keys: ["ctrl+tab", "ctrl+pagedown"], global: true, run: () => c.cycleTab(1) },
    { id: "view.prevTab", title: "Previous Tab", category: "View", keys: ["ctrl+shift+tab", "ctrl+pageup"], global: true, run: () => c.cycleTab(-1) },
    { id: "view.wordWrap", title: "Toggle Word Wrap", category: "View", keys: ["alt+z"], menu: { id: "view", group: 2, order: 1 }, run: () => c.updateSettings({ wordWrap: !c.settings.wordWrap }) },
    { id: "view.whitespace", title: "Toggle Show Whitespace", category: "View", menu: { id: "view", group: 2, order: 2 }, run: () => c.updateSettings({ renderWhitespace: !c.settings.renderWhitespace }) },
    { id: "view.eol", title: "Toggle Show End of Line", category: "View", menu: { id: "view", group: 2, order: 3 }, run: () => c.updateSettings({ showEol: !c.settings.showEol }) },
    { id: "view.minimap", title: "Toggle Minimap", category: "View", menu: { id: "view", group: 2, order: 4 }, run: () => c.updateSettings({ minimap: !c.settings.minimap }) },
    { id: "view.display", title: "Display Settings…", category: "View", menu: { id: "view", group: 2, order: 5 }, run: () => c.store.setState({ displayOpen: true }) },
    { id: "view.theme", title: "Toggle Dark/Light Theme", category: "View", menu: { id: "view", group: 2, order: 6 }, run: () => c.updateSettings({ theme: isDark(c.state.shownTheme) ? "light" : "dark" }) },
    ...THEMES.map((t) => ({ id: `view.theme.${t.id}`, title: `Theme: ${t.label}`, category: "View", run: () => c.updateSettings({ theme: t.id }) })),
    ...LAYOUTS.map((l) => ({ id: `view.layout.${l.id}`, title: `Layout: ${l.label}`, category: "View", run: () => c.updateSettings({ layout: l.id }) })),
    ...MARKDOWN_LAYOUTS.map((l) => ({ id: `view.markdownLayout.${l.id}`, title: `Markdown Files: ${l.label}`, category: "View", run: () => c.updateSettings({ markdownLayout: l.id }) })),
    ...SMALL_LAYOUTS.map((l) => ({ id: `view.smallLayout.${l.id}`, title: `Small Screens: ${l.label}`, category: "View", run: () => c.updateSettings({ smallLayout: l.id }) })),
    ...HEADERS.map((h) => ({ id: `view.header.${h.id}`, title: `Header: ${h.label}`, category: "View", run: () => c.updateSettings({ header: h.id }) })),
    ...TEXT_SIZES.map((z) => ({ id: `view.textSize.${z}`, title: `Text Size: ${z}%`, category: "View", run: () => c.updateSettings({ textSize: z }) })),
    ...DENSITIES.map((d) => ({ id: `view.density.${d.id}`, title: `Density: ${d.label}`, category: "View", run: () => c.updateSettings({ density: d.id }) })),
    ...BUTTON_SIZES.map((b) => ({ id: `view.buttonSize.${b.id}`, title: `Button Size: ${b.label}`, category: "View", run: () => c.updateSettings({ buttonSize: b.id }) })),
    { id: "view.zoomIn", title: "Zoom In", category: "View", keys: ["ctrl+="], global: true, menu: { id: "view", group: 3, order: 1 }, run: () => c.updateSettings({ fontSize: Math.min(48, c.settings.fontSize + 1) }) },
    { id: "view.zoomOut", title: "Zoom Out", category: "View", keys: ["ctrl+-"], global: true, menu: { id: "view", group: 3, order: 2 }, run: () => c.updateSettings({ fontSize: Math.max(8, c.settings.fontSize - 1) }) },
    { id: "view.zoomReset", title: "Reset Zoom", category: "View", keys: ["ctrl+0"], global: true, menu: { id: "view", group: 3, order: 3 }, run: () => c.updateSettings({ fontSize: 14 }) },
    { id: "view.folder", title: "Folder Panel", category: "View", keys: ["ctrl+shift+e"], global: true, menu: { id: "view", group: 4, order: 1 }, when: () => !!c.platform.fs.pickFolder, run: () => toggleSidebar(c, "folder") },
    { id: "view.outline", title: "Document Outline", category: "View", menu: { id: "view", group: 4, order: 2 }, run: () => toggleSidebar(c, "outline") },
    { id: "view.problems", title: "Problems", category: "View", keys: ["ctrl+shift+m"], global: true, menu: { id: "view", group: 4, order: 3 }, run: () => c.showPanel("problems", true) },
    { id: "view.panel", title: "Toggle Bottom Panel", category: "View", keys: ["ctrl+`"], global: true, menu: { id: "view", group: 4, order: 4 }, run: () => c.store.setState((s) => ({ panel: { ...s.panel, open: !s.panel.open } })) },

    // ---------------------------------------------------------------- Encoding
    ...ALL_ENCODINGS.map((e, i) => ({
      id: `encoding.convert.${e}`, title: `Convert to ${ENCODING_LABELS[e]}`, category: "Encoding", menu: { id: "encoding" as const, group: 1, order: i },
      run: () => { if (c.convertEncoding(e)) c.toast(`Will save as ${ENCODING_LABELS[e]}.`); },
    })),
    { id: "encoding.pick", title: "Change Encoding / Reopen with Encoding…", category: "Encoding", menu: { id: "encoding", group: 2, order: 1 }, run: () => c.pickEncoding() },
    { id: "eol.crlf", title: "EOL: Windows (CRLF)", category: "Encoding", menu: { id: "encoding", group: 3, order: 1 }, run: () => c.setEol("CRLF") },
    { id: "eol.lf", title: "EOL: Unix (LF)", category: "Encoding", menu: { id: "encoding", group: 3, order: 2 }, run: () => c.setEol("LF") },

    // ---------------------------------------------------------------- Language
    { id: "language.pick", title: "Change Language Mode…", category: "Language", menu: { id: "language", group: 1, order: 1 }, run: () => c.pickLanguage() },
    ...["plaintext", "sql", "powershell", "json", "jsonl", "csv", "tsv", "markdown", "env", "yaml", "xml", "csharp", "typescript", "log", "x12"].map((id, i) => ({
      id: `language.set.${id}`, title: LANGUAGE_LABELS[id] ?? id, category: "Language", menu: { id: "language" as const, group: 2, order: i }, run: () => c.setLanguage(id),
    })),

    // ---------------------------------------------------------------- Tools: line ops, case, transforms, macros
    ...(Object.keys(LINE_OPS) as LineOp[]).filter((k) => k !== "join").map((k, i) => ({
      id: `lines.${k}`, title: LINE_OP_TITLES[k], category: "Line Operations", menu: { id: "edit" as const, group: 2, order: i },
      run: () => c.transformText(LINE_OPS[k], { wholeLines: true }),
    })),
    ...(Object.keys(CASE_OPS) as CaseOp[]).map((k, i) => ({
      id: `case.${k}`, title: `Convert Case: ${CASE_TITLES[k]}`, category: "Case", menu: { id: "edit" as const, group: 3, order: i },
      keys: k === "upper" ? ["ctrl+shift+u"] : k === "lower" ? ["ctrl+u"] : undefined, editorOnly: k === "upper" || k === "lower",
      run: () => c.transformText(CASE_OPS[k], { requireSelection: false }),
    })),
    ...Object.entries(TRANSFORMS).map(([k, t], i) => ({
      id: `transform.${k}`, title: t.title, category: "Transform", menu: { id: "tools" as const, group: 2, order: i },
      run: () => c.transformText(t.run),
    })),
    { id: "x12.format", title: "X12/EDI: One Segment per Line", category: "Tools", menu: { id: "tools", group: 3, order: 1 }, run: () => c.transformText(formatX12) },
    { id: "macro.toggle", title: "Start/Stop Macro Recording", category: "Macro", keys: ["ctrl+shift+r"], menu: { id: "tools", group: 4, order: 1 }, run: () => c.macro.toggle() },
    { id: "macro.play", title: "Play Macro", category: "Macro", keys: ["ctrl+shift+q"], menu: { id: "tools", group: 4, order: 2 }, run: () => c.macro.play() },
    { id: "macro.playMultiple", title: "Run Macro Multiple Times…", category: "Macro", menu: { id: "tools", group: 4, order: 3 }, run: async () => {
      const r = await c.dialog({ title: "Run macro", message: "Repeat count, or 0 to run until the end of the file.", fields: [{ name: "n", label: "Times", value: "10", type: "text" }], buttons: [{ id: "ok", label: "Run", primary: true }, { id: "cancel", label: "Cancel" }] });
      if (r.button !== "ok") return;
      const n = parseInt(r.values.n, 10);
      if (n === 0) c.macro.playToEnd(); else if (n > 0) c.macro.play(Math.min(n, 100_000));
    } },

    // ---------------------------------------------------------------- Run (desktop)
    { id: "run.script", title: "Save and Run", category: "Run", keys: ["f5"], global: true, menu: { id: "run", group: 1, order: 1 }, when: () => !!c.platform.runner, run: () => (c.activeTab?.language === "sql" && c.platform.sql ? c.runSql() : c.runScript(false)) },
    { id: "run.selection", title: "Run Selection / Current Line", category: "Run", keys: ["f8"], global: true, menu: { id: "run", group: 1, order: 2 }, when: () => !!c.platform.runner, run: () => c.runScript(true) },
    { id: "run.stop", title: "Stop", category: "Run", keys: ["shift+f5"], global: true, menu: { id: "run", group: 1, order: 3 }, when: () => !!c.platform.runner, run: () => c.stopScript() },
    { id: "run.output", title: "Show Output", category: "Run", menu: { id: "run", group: 1, order: 4 }, when: () => !!c.platform.runner, run: () => c.showPanel("output") },
    { id: "run.rerun", title: "Re-run Last", category: "Run", keys: ["ctrl+f5"], global: true, menu: { id: "run", group: 1, order: 5 }, when: () => !!c.platform.runner, run: () => c.rerun() },
    { id: "run.history", title: "Run History…", category: "Run", menu: { id: "run", group: 1, order: 6 }, when: () => !!c.platform.runner, run: () => c.pickRunHistory() },
    { id: "run.sql", title: "Execute T-SQL (Azure SQL, Entra ID)", category: "Run", keys: ["ctrl+e"], menu: { id: "run", group: 2, order: 1 }, when: () => !!c.platform.sql, run: () => c.runSql() },

    // ---------------------------------------------------------------- Help
    { id: "help.shortcuts", title: "Keyboard Shortcuts", category: "Help", keys: ["f1"], global: true, menu: { id: "help", group: 1, order: 1 }, run: () => c.store.setState({ shortcutsOpen: true }) },
    { id: "help.keybindings", title: "Edit Keybindings (settings.json → keybindings)", category: "Help", menu: { id: "help", group: 1, order: 2 }, run: () => c.openSettings() },
    { id: "help.regex", title: "Regex Differences from Notepad++", category: "Help", menu: { id: "help", group: 1, order: 3 }, run: () => c.newUntitled(REGEX_HELP, "markdown") },
    { id: "help.about", title: "About Scratchpad", category: "Help", menu: { id: "help", group: 2, order: 1 }, run: () => c.confirm("Scratchpad", `Scratchpad 0.1.0 (${c.platform.name}).\nA Notepad++-style editor built on Monaco.`, [{ id: "ok", label: "OK", primary: true }]) },
  ];
  return cmds;
}

function undo(c: EditorController, redo: boolean) {
  const id = c.focusedTabId;
  if (id && !c.getTab(id)?.readOnly) c.undoTab(id, redo);
}

function toggleSidebar(c: EditorController, view: "folder" | "outline") {
  const s = c.state.sidebar;
  c.store.setState({ sidebar: { open: !(s.open && s.view === view), view } });
}

export async function showPalette(c: EditorController): Promise<void> {
  const items = c.commands
    .all()
    .filter((x) => x.id !== "view.palette")
    .map((x) => ({ id: x.id, group: x.category ?? "Other", label: x.title, keys: c.commands.shortcutsFor(x.id)[0] }))
    .sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label));
  const id = await c.quickPick("Type a command…", items, "Command palette");
  if (id) await c.commands.execute(id);
}
