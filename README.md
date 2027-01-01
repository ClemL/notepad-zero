# Scratchpad

A Notepad++-style editor that ships two ways from one React + TypeScript + Monaco UI:

| Target | Host | Adds |
|---|---|---|
| **Web** (`apps/web`) | Vite → Vercel, installable PWA | File System Access API open/save (Chromium), IndexedDB session restore, browser-side linting, `.env` editing |
| **Desktop** (`apps/desktop`) | Tauri 2 (Windows-first, WebView2) | Native file I/O behind a picked-paths scope, find/replace in files (Rust), PowerShell runner, ScriptDom T-SQL lint/format (.NET 10 sidecar), PSScriptAnalyzer worker, Windows environment-variable editor, Azure SQL query runner, file associations, single instance |

The UI never calls a platform API. It talks to the provider interfaces in
[`packages/core/src/providers/index.ts`](packages/core/src/providers/index.ts); each host implements them.

**New here?** [Getting started](docs/getting-started.md) covers your first five minutes. [Features](docs/features.md) is a tour of the editor, viewers, linters and desktop tools, with pictures.

![Scratchpad with a T-SQL script open and its lint findings in the Problems panel](docs/images/editor.png)

## Repository layout

```
packages/core          React UI, Monaco setup, controller, viewers, grid worker, session, commands
packages/lint-web      Browser linters: T-SQL, PowerShell, JSON/JSONL, CSV, .env, Markdown, YAML
apps/web               Web host (FSA + IndexedDB providers), PWA manifest, Playwright E2E
apps/desktop           Desktop host (Tauri providers in src/platform.ts)
apps/desktop/src-tauri Tauri app crate (commands, scope, events) + native/ (Tauri-free logic, unit-tested)
sidecar                .NET 10 JSON-RPC sidecar (ScriptDom, SqlClient) + MSTest project
scripts                Windows setup script (setup-windows.ps1) and fixture generator (spec §9.4)
docs                   Getting started and Features pages; docs/capture retakes their pictures
```

## Prerequisites

| Tool | Version used | Needed for |
|---|---|---|
| Node.js | 22+ | everything |
| pnpm | 10 (`corepack enable` or `npm i -g pnpm@10`) | everything |
| Visual Studio C++ Build Tools | 2022 (`VCTools` workload) | desktop on Windows (MSVC linker for Rust/Tauri) |
| Rust | 1.97, MSVC target on Windows | desktop |
| .NET SDK | 10.0 | sidecar (optional for dev; desktop falls back to browser linters) |
| PowerShell 7 (`pwsh`) | 7.6 | desktop Run and PS linting (falls back to `powershell.exe`) |
| PSScriptAnalyzer | optional | desktop PS analyzer rules and formatting: `Install-Module PSScriptAnalyzer -Scope CurrentUser` |
| WebView2 Runtime | Evergreen | desktop on Windows (preinstalled on Windows 11; the installer bootstraps it) |

### Vanilla Windows PC setup

On a fresh Windows 10/11 machine, run [`scripts/setup-windows.ps1`](scripts/setup-windows.ps1) from the repository root. It checks and installs missing prerequisites via `winget` (Node.js LTS, the pinned `pnpm` version, Visual Studio C++ Build Tools, Rustup + stable toolchain, WebView2, .NET 10 SDK, PowerShell 7, and `PSScriptAnalyzer`), refreshes `PATH` for the current session, runs `pnpm install` and `pnpm build:sidecar`, and warns if Tauri's dev port (`1420`) is already in use:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
```

Useful switches:
- `-Launch` — start `pnpm tauri dev` (or `pnpm dev` with `-WebOnly`) when setup finishes
- `-SkipSidecar` — skip the .NET 10 SDK and sidecar build (desktop falls back to browser linters)
- `-SkipPowerShellTools` — skip PowerShell 7 (`pwsh`) and `PSScriptAnalyzer`
- `-WebOnly` — install only Node.js, `pnpm`, and workspace JS dependencies

The script is safe to re-run; tools that are already installed are detected and skipped. Open a new PowerShell window afterward if any newly installed tool is not yet on `PATH` in existing terminals.

## Commands

```powershell
pnpm install

# Web
pnpm dev                      # http://localhost:5173
pnpm build                    # apps/web/dist (what Vercel serves; see vercel.json)
pnpm e2e                      # Playwright, Chromium

# Desktop
pnpm build:sidecar            # dotnet publish -> sidecar/publish (self-contained single file; optional in dev)
pnpm tauri dev                # dev window (Vite on http://localhost:1420); finds the sidecar in sidecar/publish
pnpm --filter @scratchpad/desktop tauri:build   # NSIS + MSI installers, sidecar bundled as a resource

# Tests
pnpm test                     # Vitest (core + lint-web)
pnpm typecheck
pnpm test:rust                # cargo test (native crate + app crate)
pnpm test:sidecar             # MSTest
node scripts/generate-fixtures.mjs [--small]   # encodings, nested JSON, 100 MB log, 500k-row CSV

# Docs
pnpm docs:images              # retakes docs/images from the web build (run pnpm build first; GIFs need ffmpeg)
```

The sidecar can also be pointed at explicitly with `SCRATCHPAD_SIDECAR=<path to Scratchpad.Sidecar.exe>`.

### Troubleshooting (desktop)

- **`pnpm` is not recognized:** Install `pnpm` 10 using one of the following, then open a new PowerShell window so `PATH` refreshes:
  ```powershell
  npm install -g pnpm@10
  # or via Corepack (may require an elevated PowerShell):
  corepack enable
  corepack prepare pnpm@10.28.0 --activate
  # or standalone via winget:
  winget install -e --id pnpm.pnpm
  ```
- **`Error: Port 1420 is already in use` during `pnpm tauri dev`:** The desktop Vite dev server uses port `1420` with `strictPort: true` (Tauri's default dev port). Either inspect and stop the process holding port `1420`:
  ```powershell
  Get-NetTCPConnection -LocalPort 1420 -ErrorAction SilentlyContinue |
    Select-Object LocalAddress, LocalPort, State, OwningProcess, @{n='Process';e={(Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName}}
  Stop-Process -Id <PID>
  ```
  or switch both `apps/desktop/vite.config.ts` (`server.port`) and `apps/desktop/src-tauri/tauri.conf.json` (`build.devUrl`) to another free port (for example, `1421`).
- **Running without building the .NET sidecar:** `pnpm build:sidecar` is optional for local development; if `sidecar/publish` is missing, `pnpm tauri dev` still starts and falls back to the browser-side linters.

## Architecture notes

1. **Encoding lives once, in core.** Providers move bytes (`readBytes`/`writeBytes`); `text/encoding.ts` detects and
   converts UTF-8, UTF-8 BOM, UTF-16 LE/BE and Windows-1252 and preserves CRLF/LF. The Rust crate mirrors the same
   rules for find/replace in files, so multi-file replace keeps each file's encoding and line endings.
2. **Desktop file scope (spec §6.1).** No `fs` or `shell` plugin permissions are granted to the webview. Every file
   command checks a runtime allow-list that grows only from native dialogs, drag-drop, "Open with"/second-instance
   arguments, opened folders, and the paths recorded in the session file when they were last in scope.
3. **Helpers speak line-delimited JSON-RPC 2.0 over stdio.** `native/src/rpc.rs` starts the .NET sidecar and the
   `pwsh` worker on first use, correlates responses by id, restarts them after a crash and drains stderr without
   logging it. The Tauri layer only forwards an allow-listed set of methods.
4. **Grid data stays in a Web Worker.** CSV parsing (PapaParse), JSON flattening, sort, filter, column stats and
   export run in `grid/dataWorker.ts`; the UI pages rows in 256-row blocks into a virtualized table.
5. **Environment editor.** Registry reads/writes go through `winreg` with raw `REG_SZ`/`REG_EXPAND_SZ` values (never
   `setx`). Each apply writes a JSON backup of both scopes first, then writes, then broadcasts
   `WM_SETTINGCHANGE("Environment")`. Machine writes run in an elevated copy of the app
   (`scratchpad.exe --elevated-env-apply <request.json>`, UAC `runas`); the main window never runs elevated.
6. **Desktop saves are atomic** (`native/src/fsio.rs`, used by Save and by replace in files). The new bytes go to a
   temp file beside the original, flushed to disk, which `ReplaceFileW` then swaps in: unlike a rename, that keeps the
   file's ACL, attributes, creation time and alternate data streams (Mark-of-the-Web). A file another program holds
   open without delete sharing is written in place instead; other errors (a full disk) leave the original untouched.
7. **PowerShell runs cannot leave processes behind.** The shell starts suspended, joins a job object
   (`KILL_ON_JOB_CLOSE`), then resumes, so even a child it starts in its first instant is inside the job and Stop
   ends the whole tree. Outside Windows the shell leads its own process group and Stop signals the group.

## Spec coverage

Legend: ✅ implemented · ◐ partial · ❌ not implemented. W = web, D = desktop.

### 4.1 Tabs and files

| Feature | Status | Notes |
|---|---|---|
| Tabs: drag reorder, middle-click close, dirty indicator, confirm on close | ✅ W D | |
| Session restore incl. unsaved buffers | ✅ W D | Every N s (setting `sessionSaveIntervalSec`, default 5), on blur, `visibilitychange`, `pagehide`; desktop also on window close. Web: IndexedDB (+ persisted FSA handles). Desktop: `%APPDATA%\Scratchpad\session\session.json` |
| Untitled "new 1", "new 2"; recent files | ✅ W D | Web recent files re-request permission after reload |
| External change detection + reload prompt | ✅ D | Rust `notify`, parent-folder watch so atomic saves by other editors are seen |
| Tail mode (P2) | ✅ W* D | View > Tail Mode or the status-bar **Tail** button. Tab goes read-only; data appended on disk is added at the end (not an undo step) and the view follows while scrolled to the bottom. Polls every `tail.intervalMs` (default 1000) plus file-change events, because Windows directory notifications can lag for a file another process keeps open. A file that shrinks, or whose first 1 KiB changed (cleared and refilled past the old size between polls, or replaced by rotation), is reloaded; CRLF split across reads is joined; multi-byte characters split across reads are kept. Save is refused while following. Survives session restore. Large-file tabs index only the appended part, so following a 100 MB log does not rescan it. Desktop: `fs_read_from` reads only the new bytes (≤ 16 MiB per call, share mode read/write/delete) plus the head from the same handle. *Web: files opened with File > Open (Chromium FSA), not dropped files |
| Folder tree | ✅ W* D | *Chromium only (`showDirectoryPicker`) |
| Encoding / EOL detect + convert, status bar toggles | ✅ W D | "Convert to" vs "Reopen with" are separate actions |
| Split view (shared model) | ✅ W D | |
| Single instance, "Open with" to running window | ✅ D | `tauri-plugin-single-instance` |
| File associations | ✅ W* D | Web: PWA `file_handlers`; desktop: `bundle.fileAssociations` |
| Large-file mode (> 20 MB, read-only, virtualized) | ✅ W D | CSV/TSV open straight in the grid |
| Save as admin (P2) | ❌ | |

### 4.2 Find and replace

| Feature | Status | Notes |
|---|---|---|
| Find / Replace / Replace All in file | ✅ | Monaco find widget |
| Replace All in all open tabs | ✅ | One undoable edit per model, count per tab |
| Find / Replace in Files | ✅ W* D | Desktop: Rust `ignore` walker + `fancy-regex`, parallel. Web: picked folder, JS engine |
| Mandatory replace preview with per-file diff | ✅ | Apply re-checks each file and skips any that changed since the preview |
| Results panel: jump, filter, collapse by file | ✅ | |
| Mark all, count matches, bookmarks | ✅ | Bookmarks: toggle/next/prev/copy/remove marked lines |
| `\n` and `$1`/`\1` in replace; regex differences documented | ✅ | Help > Regex differences (`editor/regexHelp.ts`) |

### 4.3 Linting and formatting

| Language | Web | Desktop | Formatter |
|---|---|---|---|
| T-SQL | ◐ Token-level linter (SP000–SP008) | ✅ ScriptDom (`TSql170Parser`) with the same SP rule ids; batch-by-batch so one syntax error does not hide other findings | Desktop: `Sql170ScriptGenerator` (refuses scripts with comments, see deviations) |
| PowerShell | ✅ Tokenizer + rule set (aliases, `Write-Host`, `Invoke-Expression`, credentials, plain-text passwords) | ✅ AST parse errors always; PSScriptAnalyzer when installed (honors workspace `PSScriptAnalyzerSettings.psd1`), else AST + browser rules | `Invoke-Formatter` (desktop, needs PSScriptAnalyzer) |
| JSON / JSONL / JSONC | ✅ | ✅ | Pretty / minify |
| CSV / TSV | ✅ ragged rows, stray/unclosed quotes | ✅ | – |
| `.env` | ✅ duplicates, invalid names, unquoted spaces | ✅ | – |
| Markdown | ✅ MD001, MD025, MD040, MD045 | ✅ | – |
| YAML | ◐ syntax only | ◐ | – |
| Rule config `scratchpad.lint.json` | ✅ | ✅ | `.sqlfluff` is not read |

Lint runs on open, on save, and debounced on change (`lint.debounceMs`, default 750). If the sidecar or `pwsh` is
unavailable the desktop falls back to the browser linters and retries the helper at most once a minute.

### 4.4 Run (PowerShell, desktop)

| Feature | Status | Notes |
|---|---|---|
| Save and Run (F5), Run Selection (F8), Stop (Shift+F5) | ✅ | `pwsh -NoLogo -NoProfile -NonInteractive -File <path>`, cwd = file folder; falls back to `powershell.exe`. F8 temp file in `%TEMP%\Scratchpad\` (UTF-8 BOM, CRLF), deleted after the run. Stop terminates the job object (whole tree); the shell joins the job before it runs its first instruction |
| Output panel: stdout/stderr (red), exit code, duration, `file:line` links, exact command line header | ✅ | |
| `param()` prompt | ✅ | AST via the pwsh worker; switches become checkboxes |
| Profile toggle, explicit `-ExecutionPolicy Bypass` toggle | ✅ | Both off by default |
| Mark-of-the-Web warning | ✅ | `Zone.Identifier` ZoneId 3/4 |
| Run history (P2) | ✅ | Last `run.historyLimit` runs (default 20) with output, exit code, duration and arguments; **in memory only, never written to disk**. Output panel *History* list, **Re-run** (same script/selection/arguments; saves the file first if it has unsaved edits), Run > Re-run Last (Ctrl+F5), Run > Run History… |

### 4.5 Viewers

| Viewer | Status | Notes |
|---|---|---|
| Markdown | ✅ | markdown-it, GFM tables/task lists, highlighted fences, Mermaid (lazy, `securityLevel: strict`), DOMPurify, scroll sync, relative images (desktop, via asset protocol for that file only) |
| JSON → grid | ✅ | Union-of-keys columns, flatten toggle vs expandable cells, root object → key/value, JSONL, `$.items[3].name` breadcrumb |
| CSV/TSV → grid | ✅ | Worker parse, delimiter sniffing, header toggle, sort/filter/resize, row count, column stats |
| Grid export | ✅ | Copy selection as TSV; export filtered view as CSV |
| Large data | ✅ | Preview cap `grid.previewRowCap` (200,000) with "Load all" |
| Grid editing → write back (P2) | ✅ CSV/TSV | Double-click, F2, Enter or typing edits a cell; Enter/Tab commit and move, Esc cancels; Delete clears the selection; paste of an Excel/TSV block; **+ Row**, **Delete row(s)**, Undo/Redo; **✎** renames a column in the header row. Sort, filters and column widths survive reloads caused by text changes (Undo, typing in split view, tail) while the columns stay the same. Each grid action is one undoable edit on the text. Only changed records are rewritten: other fields keep their raw text, quotes are added when a value needs them (or the file quotes every field), line endings follow the file on save. Off for read-only tabs, tail mode, files with unbalanced quotes, and **+ Row** while a row cap is in effect. JSON grid stays read-only |

### 4.6 Environment variables (desktop)

| Feature | Status | Notes |
|---|---|---|
| User and Machine side by side; add/edit/delete | ✅ | Machine writes via the elevated helper |
| PATH editor | ✅ | Reorder, add/remove, missing-on-disk and cross-scope duplicate flags |
| Preserve `REG_EXPAND_SZ`; never `setx` | ✅ | Raw registry values; a Windows-only test writes a 5,000-character value and an expandable value to `HKCU\Software\Scratchpad\Test` |
| Broadcast `WM_SETTINGCHANGE` + restart note | ✅ | |
| Backup before every write, one-click restore | ✅ | `%APPDATA%\Scratchpad\env-backups\env_yyyyMMdd_HHmm.json` (`_2`, `_3` on collision) |
| Secret masking, expand preview | ✅ | |
| Web: `.env` files only | ✅ | Key/value grid, masking, lint |

### 4.7 Editing basics

✅ Column selection and multi-cursor, line operations (sort asc/desc/numeric, dedupe, remove empty, trim, join,
reverse), case conversions (UPPER, lower, Title, camelCase, snake_case), duplicate/move/delete line, folding, word
wrap, whitespace/EOL display, zoom, minimap, macros (record, play, play N times), text transforms (Base64, URL, JSON
escape, XML pretty-print, SHA-256), compare two tabs, outline (functions, SQL procedures, Markdown headings), command
palette, language auto-detect + manual override, Display settings, font settings.
❌ Hex view (P2), spell check (P2).

**Display settings** (the gear at the menu bar's end, View › Display Settings…, or `Theme:`, `Layout:`, `Header:`,
`Density:`, `Text Size:` and `Button Size:` in the command palette) hold what every one of the owner's apps offers, in the same
order: **Theme** (System, the default, follows the device's light or dark mode; Light; Dark; OLED, true black for
AMOLED screens; High contrast; then md-notebook's Terminal, Paper and Fluent), **Layout** (Tabs, Document list, Text and grid), **Header** (Standard, Compact), **Density** (Compact, Normal, Cozy), **Text size** (75% to 130%, for the interface and
the editor's font), **Button size** (Auto, Medium, Small), **Markdown files** (Write and read, Like other files), **Small screens** (Folded, Same layout), **This screen**, **Keyboard shortcuts** and **Reset display
settings**. They are saved in settings.json as `theme`, `layout`, `header`, `density`, `textSize`, `buttonSize`, `markdownLayout` and `smallLayout`;
the ones that change colours and sizes have a copy in localStorage so the next start paints in them before settings.json loads. Colours and fonts (Segoe UI Variable,
Cascadia Code) come from `packages/core/src/palette.css`, identical in the owner's other apps, and the editor's theme
is built from the same colours.

### 5. Extras

| Feature | Status | Notes |
|---|---|---|
| Azure SQL runner (Entra ID) | ✅ D | `DefaultAzureCredential` token callback, encrypted connection, no passwords stored. Read-only mode: one transaction, always rolled back, plus `ApplicationIntent=ReadOnly`. Batches split by the parser, so a syntax error stops execution before connecting. 10,000 rows per result set shown |
| Azure DevOps work-item links | ✅ | `#1234` / `AB#1234` → `https://dev.azure.com/<organization>/<project>/_workitems/edit/1234` once `azureDevOps.organization` and `.project` are set in settings.json; none is built in |
| YAML lint | ◐ | Syntax only; Azure Pipelines schema not wired |
| X12/EDI viewer | ✅ | Segment-per-line formatting and element highlighting |

### 6. Security

1. Webview has no fs/shell plugin permissions; the picked-paths scope is enforced in Rust for every file command.
2. CSP on both builds: no remote scripts; Markdown sanitized; Mermaid strict.
3. Code runs only on F5/F8; the output header shows the exact command line.
4. Elevation per operation (Machine env writes) through a separate UAC-elevated process.
5. No logging of env values, file contents or SQL results; helper stderr is drained and discarded; secret-looking
   env names are masked.
6. Web build has no server component; everything runs in the browser.

### 7. Keymap

All spec defaults are bound (Ctrl+F/H, Ctrl+Shift+F, Ctrl+S, Ctrl+Shift+S, F5/F8/Shift+F5, Ctrl+Shift+V,
Ctrl+Shift+P, Ctrl+Tab/Ctrl+Shift+Tab, Alt+drag). F1 or Help > Keyboard Shortcuts opens a dialog that lists every
key by section, with a filter; overrides go in the `keybindings` section of Settings (File > Settings) and show there,
in the menus and in the palette. Keys the editor handles itself (Find, Replace, Go to Line, Move Line, Toggle
Comment) are a command's `hint`: shown everywhere, never rebound. Buttons name their keys in their tooltips.

F1 follows the standard shared with the owner's other apps (F1 lists the shortcuts) rather than VS Code's (F1 opens
the palette); the palette stays on Ctrl+Shift+P, and outside the editor Ctrl+K and `/` open it and `?` lists the shortcuts.
Alt and a letter opens a menu (Alt+F for File), and the arrow keys, Enter and a first letter run it. Ctrl+Shift+V keeps VS Code's meaning here (toggle preview), where the
other apps use it for paste.

## Deviations from the spec

| Spec | Implemented | Reason |
|---|---|---|
| Providers expose `read`/`write` of text | `readBytes`/`writeBytes`; text helpers in core | Encoding/EOL logic written once instead of per host |
| AG Grid Community | Own virtualized grid on `@tanstack/react-virtual` | Range selection and clipboard copy are AG Grid Enterprise features |
| `node-sql-parser` for web T-SQL | Token-level linter | The spec lists its T-SQL coverage as unverified (§11.1); a token-level linter cannot raise false syntax errors on valid procs, `GO` batches or temp tables. The desktop build gets full parsing from ScriptDom |
| Rust `grep-searcher` | `ignore` + `fancy-regex` | Same pattern semantics as the JS engine (lookaround, backreferences) |
| `Authentication=Active Directory Default` connection string | `AccessTokenCallback` with `DefaultAzureCredential` | SqlClient 8 moved Entra support to an extension package; the callback is explicit and equivalent |
| ScriptDom formatter for all scripts | Refuses scripts with comments | The generator rebuilds from the parse tree and drops comments |
| Sidecar in `binaries/` (`externalBin`) | Bundled as a `sidecar/` resource via `tauri.bundle.json` | `externalBin` must exist when `cargo build` runs, so every dev build would first need a 60 MB `dotnet publish`. The resource is added only for installer builds; dev builds find `sidecar/publish` |
| Session under `%APPDATA%\Scratchpad\session\` | Same on Windows; platform app-data folder elsewhere | – |
| `monaco-yaml` schema lint | Syntax-only YAML lint | Deferred |

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request to `main`, on pushes to `main`, and on demand:

| Job | Runner | What it runs |
|---|---|---|
| Web (Linux) | `ubuntu-latest` | `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm build:desktop-ui`, `pnpm e2e` in Google Chrome (`PW_CHANNEL=chrome`) |
| Windows tests | `windows-latest` | `pnpm test:rust` (including the registry, job-object and PowerShell tests that only build on Windows), `pnpm test:sidecar`, `pnpm e2e` in Microsoft Edge (`PW_CHANNEL=msedge`), PSScriptAnalyzer on the PowerShell scripts, and `scripts/setup-windows.ps1 -SkipInstallDeps` |
| Windows installer | `windows-latest` | `tauri:build` (sidecar + MSI and NSIS installers), uploaded as the run's `scratchpad-windows-<sha>` artifact for 14 days. Unsigned |

## Verification status

| Check | Result |
|---|---|
| Vitest (core + lint-web) | 72 passed |
| `tsc --noEmit` (core, lint-web, web, desktop) | clean |
| Playwright web E2E (Chromium) | 29 passed (3 consecutive full runs): CSV grid write-back (quoting, multi-line record, add/delete, undo, paste, CRLF on save; sort kept after edit; sort and filters kept after Undo; Undo inside the preview debounce; column rename; unbalanced quotes turn editing off), tail mode (append, split CRLF, truncation, save refused, resume after reload; cleared-and-refilled file; large-file mode), run history (fake runner: view past run, re-run, limit, not in session snapshot), session restore, FSA UTF-16LE/CRLF round trip + handle restore, save-as conversion, replace in tabs + undo, lint, Markdown, JSON grid, CSV grid, 50 MB CSV (longest main-thread task 154 ms), palette, compare |
| `cargo test` (native + app crate, Linux) | passing; replace preview over 5,000 files 0.14 s, preview + apply 0.47 s (release build, tmpfs) |
| `cargo check --target x86_64-pc-windows-msvc` | clean (Windows-only code type-checks; registry/job-object/elevation tests not run) |
| MSTest (sidecar) | 21 passed |
| Desktop smoke test (Linux, Xvfb) | app starts, opens a file passed on the command line, shows sidecar/fallback T-SQL markers, writes the session |
| PowerShell worker | ping, `ps.lint` parse errors, `ps.parameters` verified with pwsh 7.6 (PSScriptAnalyzer not installed in CI) |

**Covered by CI's Windows job, not by these local runs:** the registry round trip against
`HKCU\Software\Scratchpad\Test`, the job-object kill of a process tree, and `ReplaceFileW` keeping a file's alternate
data streams, hidden attribute and creation time. **Still manual:** Machine writes through UAC, `WM_SETTINGCHANGE`
visibility in a new terminal, Mark-of-the-Web detection, WebView2 rendering, installers and file associations, Azure SQL against a real database.
