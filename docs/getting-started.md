# Getting started with Scratchpad

Scratchpad is a Notepad++-style text editor built on Monaco, the editor inside VS Code. It runs in the
browser as an installable web app, and on Windows as a desktop app that adds a PowerShell runner, an
Azure SQL query runner and an environment-variable editor.

It is made for the files of data and IT work: T-SQL and PowerShell scripts, CSV and JSON extracts,
Markdown notes and log files.

![Scratchpad with a T-SQL script open and three lint findings in the Problems panel](images/editor.png)

**Other pages:** [Features](features.md) · [README](../README.md)

---

## What you need

| To use | You need |
|---|---|
| The web app | Edge or Chrome. Other browsers work, but without opening folders or saving in place |
| The desktop app | Windows 10 or 11 with the WebView2 runtime, which the installer adds if it is missing |
| PowerShell features (desktop) | PowerShell 7 (`pwsh`); PSScriptAnalyzer is optional |

To run it locally on a fresh Windows PC, run the setup script from the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
```

Once prerequisites are installed, run `pnpm install`, then `pnpm dev` (web, http://localhost:5173) or
`pnpm tauri dev` (desktop, Vite on http://localhost:1420; run `pnpm build:sidecar` first for ScriptDom
T-SQL linting and Azure SQL). See the README's [Vanilla Windows PC setup](../README.md#vanilla-windows-pc-setup),
[Commands](../README.md#commands) and [Troubleshooting](../README.md#troubleshooting-desktop) sections for
script options and fixes for common issues (such as installing `pnpm` or freeing port `1420`).

## Web or desktop

```mermaid
flowchart TB
    ui["One editor<br/>tabs, Monaco, viewers, linters, palette"]
    ui --> web["Web app<br/>open and save in place (Edge, Chrome)<br/>session kept in the browser<br/>works offline once installed"]
    ui --> desk["Windows desktop app<br/>native files, find in files<br/>Run PowerShell (F5 / F8)<br/>T-SQL parsing and formatting<br/>Azure SQL runner<br/>environment variables"]
```

Start with the web app. Move to the desktop app when you want to run scripts or edit Windows
environment variables.

## Your first five minutes

![Typing four lines, then sorting them and changing them to Title Case from the command palette](images/first-run.gif)

### 1. Type or open something

The app starts with an empty tab, **new 1**. Type into it, or press **Ctrl+O** to open files, or drop
files on the window. **Alt+N** opens another tab; browsers keep Ctrl+N for themselves.

Unsaved tabs are not lost. The session, unsaved text included, is kept every few seconds and comes back
when you reopen the app.

### 2. Run any command from the palette

Press **Ctrl+Shift+P**, or the search box in the menu bar, and type part of a command: *sort*, *upper*, *dedupe*, *base64*, *compare*. Each
command shows its key, so the palette is also how you learn the shortcuts.

<img src="images/palette.png" alt="The command palette filtered to line operations" width="620">

### 3. Read the status bar

The status bar shows problems, the cursor position, line endings, encoding and language. Click
Problems, line endings, encoding and language to change them. *Convert to* rewrites the file in a new encoding; *Reopen with* reads it again in
another one.

![The status bar: problems, position, size, line endings, encoding and language](images/status-bar.png)

### 4. Preview a CSV, JSON or Markdown file

Press **Ctrl+Shift+V** to cycle Edit, Preview and Split. CSV and JSON open in a grid, Markdown in a
rendered page.

![A CSV file in the grid, with the statistics for one column](images/csv-grid.png)

### 5. Save

**Ctrl+S** saves in place in Edge and Chrome, keeping the file's encoding and line endings. A dropped file
asks where to save the first time; browsers without the File System Access API download the file
instead.

## Tips for a first week

- **F1** lists every shortcut, with a filter.
- **Alt** and a letter opens a menu: **Alt+F** for File, **Alt+V** for View.
- **Ctrl+Shift+F** finds across open tabs, or across a folder in Edge, Chrome and the desktop app.
- **Alt+D** compares the current tab with another.
- **Ctrl+Shift+M** opens Problems: T-SQL, PowerShell, JSON, CSV, `.env`, Markdown and YAML are checked as
  you type.
- **File › Settings (JSON)** (**Ctrl+,**) holds everything else, including your own keybindings.

## Common questions

**Where are my files stored?**
On your device only. The web app keeps the session in the browser's IndexedDB; the desktop app keeps it in
`%APPDATA%\Scratchpad\session\`. Nothing is uploaded.

**Can it open a 100 MB log?**
Yes. Files over 20 MB open read-only in large-file mode, and CSV files that large open straight in the
grid. **View › Tail Mode** follows a log as it grows.

**Why does F1 not open the command palette, as in VS Code?**
F1 lists the shortcuts in every app of this family; the palette is **Ctrl+Shift+P**.

---

Next: [Features](features.md), the full tour.
