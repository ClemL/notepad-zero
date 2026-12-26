# Scratchpad features

A tour of what Scratchpad does, with pictures from the web app. New to it? Start with
[Getting started](getting-started.md). The [README](../README.md) has the full feature table, with what
each build supports.

## Contents

- [How it works](#how-it-works)
- [Tabs, files and encodings](#tabs-files-and-encodings)
- [Editing](#editing)
- [Find, replace and compare](#find-replace-and-compare)
- [Linting and formatting](#linting-and-formatting)
- [Viewers: Markdown, CSV and JSON](#viewers-markdown-csv-and-json)
- [Large files and tail mode](#large-files-and-tail-mode)
- [Desktop only: Run, Azure SQL and environment variables](#desktop-only-run-azure-sql-and-environment-variables)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Layouts](#layouts)
- [Display settings and themes](#display-settings-and-themes)
- [Phones and tablets](#phones-and-tablets)
- [Security](#security)

---

## How it works

```mermaid
flowchart LR
    subgraph ui["Shared UI (packages/core)"]
        editor["Monaco editor<br/>tabs, palette, viewers"]
        lint["Browser linters<br/>(packages/lint-web)"]
        worker["Grid worker<br/>CSV and JSON parsing"]
    end
    providers{{"Provider interfaces"}}
    subgraph web["Web host"]
        fsa["File System Access API"]
        idb["IndexedDB session"]
    end
    subgraph desktop["Desktop host (Tauri 2)"]
        rust["Rust: file scope,<br/>find in files, watcher"]
        sidecar[".NET 10 sidecar:<br/>ScriptDom, SqlClient"]
        pwsh["pwsh worker:<br/>Run, PSScriptAnalyzer"]
    end
    editor --> providers
    lint --> editor
    worker --> editor
    providers --> web
    providers --> desktop
```

The UI never calls a platform API itself; each host implements the same providers. Encoding and
line-ending rules live once, in the shared code, so both builds keep a file's bytes the same way.

## Tabs, files and encodings

- **Tabs** reorder by dragging, close with a middle click, and show ● while unsaved. Untitled tabs are
  **new 1**, **new 2** and so on.
- **Session restore** keeps every tab, unsaved text included, and saves it every few seconds, on blur and
  when the window closes.
- **Encodings:** UTF-8, UTF-8 with BOM, UTF-16 LE and BE, and Windows-1252 are detected; CRLF and LF are
  kept. *Convert to* and *Reopen with* are separate actions.
- **Folders:** **File › Open Folder…** shows a tree (Edge, Chrome and the desktop app).
- **Split view** shows one file twice (**Ctrl+\\**).

<img src="images/menu-file.png" alt="The File menu, each command with its key" width="420">

## Editing

Everything Monaco offers (multi-cursor, column selection with Alt+drag, folding, minimap) plus Notepad++'s
line tools: sort (text, numbers, ignoring case), remove duplicate or empty lines, trim, join and reverse.
Case conversions include UPPER, lower, Title, camelCase and snake_case. Macros record and replay keys.
Text transforms cover Base64, URL encoding, JSON escaping, XML pretty-printing and SHA-256.

All of it is in the command palette (**Ctrl+Shift+P**, or the search box in the menu bar), each command with
its key. Type `?` first to list only the commands with a key.

<img src="images/palette.png" alt="The command palette, filtered to line operations" width="620">

<img src="images/menu-view.png" alt="The View menu: palette, preview, split, compare, tail mode, wrap, display settings, zoom and panels" width="420">

## Find, replace and compare

- **Find** and **Replace** in the file (**Ctrl+F**, **Ctrl+H**), with regular expressions, `$1` and `\1`,
  and `\n` in the replacement. **Help › Regex differences** explains how the engine differs from
  Notepad++'s.
- **Replace in all open tabs** (**Ctrl+Shift+H**) makes one undoable edit per tab and counts the
  replacements.
- **Find in files** (**Ctrl+Shift+F**) searches the open tabs or a folder. **Replace in files** always
  shows a preview with a per-file diff first, and skips any file that changed since the preview.
- **Bookmarks** and **Mark all** collect matching lines to copy or remove.
- **Compare with tab** (**Alt+D**) opens a side-by-side diff.

![Find in files across the open tabs: five matches in two files](images/find-in-tabs.png)

![Comparing two versions of a pharmacy list: one changed row, one removed](images/compare.png)

## Linting and formatting

Files are checked when opened, when saved, and as you type. Findings appear as squiggles and in
**Problems** (**Ctrl+Shift+M**).

| Language | What is checked |
|---|---|
| T-SQL | `SELECT *`, `NOLOCK`, `DELETE` or `UPDATE` without `WHERE`, and more (rules SP000–SP008). The desktop app parses with ScriptDom and formats |
| PowerShell | Aliases, `Write-Host`, `Invoke-Expression`, plain-text passwords. The desktop app adds parse errors and PSScriptAnalyzer, and formats |
| JSON, JSONL, JSONC | Syntax; pretty-print and minify |
| CSV, TSV | Ragged rows, stray and unclosed quotes |
| `.env` | Duplicates, invalid names, unquoted spaces |
| Markdown | Heading levels, one top heading, fence languages, image alt text |
| YAML | Syntax |

Rules can be turned off or changed in a `scratchpad.lint.json` file.

![A PowerShell script with two alias warnings and a Write-Host warning in Problems](images/powershell.png)

## Viewers: Markdown, CSV and JSON

**Ctrl+Shift+V** cycles Edit, Preview and Split; the status bar has the same three buttons.

**Markdown** renders GitHub tables, task lists, highlighted code and Mermaid diagrams, sanitized, with
scroll kept in step. `AB#1234` becomes a link to the Azure DevOps work item once `azureDevOps.organization`
and `azureDevOps.project` are set in settings.

![Release notes in Split view: the Markdown source beside the rendered page, with a table and a Mermaid flow](images/markdown.png)

**CSV and TSV** open in a grid: delimiter detected, header row on or off, sort, filter per column or across
all, column statistics, copy as TSV, and export of the filtered rows. The grid also edits: double-click, F2
or type, add and delete rows, paste a block from Excel, and rename columns. Each edit is one undoable change
to the text, and only changed records are rewritten.

![The pharmacy CSV in the grid, sorted, with the statistics for Claims](images/csv-grid.png)

![Sorting the grid by Paid, filtering it to MA, and opening a column's statistics](images/csv-grid.gif)

**JSON** opens as a grid too: the union of keys as columns, nested objects flattened (`address.city`) or
expandable, and a path such as `$.items[1].member` for the selected cell.

![A JSON file's items array in the grid, flattened, with the selected cell's path in the footer](images/json-grid.png)

## Large files and tail mode

- Files over **20 MB** open read-only in large-file mode, virtualized. CSV files that size open straight
  in the grid, parsed in a worker; 200,000 rows show at once, with **Load all** for the rest.
- **Tail mode** (**View › Tail Mode**, or **Tail** in the status bar) follows a log as it grows. It keeps
  up with files that are truncated or rotated, and the view stays at the end while you are scrolled to
  the bottom.

## Desktop only: Run, Azure SQL and environment variables

```mermaid
flowchart LR
    f5["F5 Save and Run<br/>F8 Run Selection"] --> pwsh["pwsh -NoProfile<br/>-NonInteractive -File"]
    pwsh --> out["Output panel<br/>stdout, stderr in red,<br/>exit code, file:line links"]
    out --> hist["Run history<br/>in memory only"]
    stop["Shift+F5 Stop"] -.->|"ends the whole<br/>process tree"| pwsh
```

- **Run PowerShell:** **F5** saves and runs the script, **F8** runs the selection, **Shift+F5** stops it.
  A script with `param()` asks for its parameters first. The output's header shows the exact command line.
- **Azure SQL:** runs T-SQL with your Entra ID sign-in; no password is stored. Read-only mode runs in a
  transaction that is always rolled back.
- **Environment variables:** User and Machine side by side, a PATH editor that flags missing folders and
  duplicates, a backup before every change, and one-click restore. Machine changes go through a separate
  elevated process.

The web app edits `.env` files instead, in a key/value grid with masking.

## Keyboard shortcuts

**F1** (or **Help › Keyboard Shortcuts**) lists every key by section, with a filter. Override any of them
in the `keybindings` section of Settings; the menus, palette and this list follow.

<img src="images/shortcuts.png" alt="The Keyboard Shortcuts dialog, by section" width="620">

F1 follows the standard shared with the other apps of this family (md-notebook, CSV Inspector, Release Log
Analytics, ZipToContext, excel lite and Execution Plan Analyzer). The palette stays on **Ctrl+Shift+P**;
outside the editor **Ctrl+K** and **/** open it too, and **?** lists the shortcuts. **Alt** and a letter opens
a menu (**Alt+F** for File), then the arrow keys and Enter run it.

## Layouts

**Display settings › Layout** (or `layout` in the command palette) arranges the window. Open files, their undo
history and unsaved changes stay when you switch.

- **Tabs**, the default: the menus, a row of tabs and the editor.
- **Document list**: the open files down the left side, each with its first line and a dot when it has unsaved
  changes. A box filters them, and files never saved to disk are listed apart.
- **Text and grid**: one bar, and CSV or JSON as text and grid side by side. Selecting a cell marks the line it
  comes from, sorted or filtered too, and shows the column's total, average and empty cells.

<img src="images/layout-list.png" alt="Document list: five open files on the left, a SQL file on the right" width="620">

<img src="images/layout-data.png" alt="Text and grid: a CSV as text and as a grid, the selected cell's line marked" width="620">

**Markdown files** open as text and page side by side (**Write**, **Both**, **Read**), with Undo, Redo, Find,
Task, Table, Copy and Save under them. Task adds a checkbox to the line or ticks it. Set **Markdown files** to
**Like other files** to open them as text alone.

**Small screens**: in a window up to 640 pixels wide, such as a folded phone, one bar replaces the menus and
tabs. Tap the file's name for the open files; a row above the keyboard types `#`, `|`, `{ }` and other characters
a phone keyboard hides. Long lines wrap. **Same layout** keeps the layout chosen above there too.

In every layout but Tabs, the menus are behind the button at the bar's left end, and **Alt+F** and the other
menu keys still open them.

## Display settings and themes

The gear at the end of the menu bar holds the theme (System, Light, Dark, OLED, High contrast, Terminal,
Paper, Fluent), the [layout](#layouts), the header (Standard or Compact), density,
text size (75% to 130%, for the interface and the editor), this screen's size, the keyboard shortcuts and a
reset. The editor's colors follow the theme.

<img src="images/display-settings.png" alt="Display settings" width="460">

![A PowerShell script in the Dark theme](images/theme-dark.png)

## Phones and tablets

The web app works on Android: a folded phone gets a bar, a file switcher and a key row of its own
(see [Layouts](#layouts)), and a tablet the same layouts as a PC. Install it from the browser menu to open it like an app.

<img src="images/phone.png" alt="Scratchpad on a folded phone, with a Markdown file open" width="320">

## Security

- Code runs only on **F5** or **F8**, never on open.
- The desktop webview has no file or shell permissions. Every file command is checked in Rust against the
  files and folders you picked.
- Both builds have a Content Security Policy with no remote scripts; Markdown is sanitized and Mermaid runs
  in strict mode.
- No environment value, file content or query result is logged.
