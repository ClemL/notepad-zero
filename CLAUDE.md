# CLAUDE.md

Guidance for Claude Code (and anyone else) working in this repository.

## Working agreements

* **Always start a new branch for each request.** Never commit to `main`, the default branch, and never stack an
  unrelated request on an earlier request's branch. If a request's PR has already been merged, restart from the latest
  `main`. Name the branch after the work (`claude/<short-description>`).
* **Open a pull request when the work is done**, against `main`, summarizing what changed and why.
* **Delete a branch once its pull request merges.** The repository's "Automatically delete head branches" setting
  (Settings › General) does it on merge. If the branch is still there, delete it with
  `git push origin --delete <branch>`, or say so where the push is refused.
* **A CI job GitHub never started is not a failed test.** When Actions refuses to start a job because the account's
  payment failed or its spending limit is reached (the job's annotation says so, and it ran no steps), ignore that
  red check and go by the local checks. If the owner says they are out of tokens, the local checks can be skipped
  too: merge when they ask.
* **Run the local checks before opening the PR:** `pnpm typecheck`, `pnpm test`, `pnpm build`,
  `pnpm build:desktop-ui`, and `pnpm e2e` (plus `pnpm test:rust` and `pnpm test:sidecar` when touching Rust or the
  .NET sidecar).
* **Post the links at the end of every response**, so they are one click away:
  * App: https://clems-notepad-zero.vercel.app
  * Repo: https://github.com/ClemL/notepad-zero
* **Check UI work at the owner's four devices:** OnePlus Open folded (425×946) and unfolded (864×930), Galaxy Tab S
  Ultra portrait (924×1480) and landscape (1480×924), in `apps/web/e2e/display.spec.ts`. If Display settings' "This
  screen" reports other figures on a real device, correct the tests. Primary browsers: current Edge and Chrome on Windows.

## What this is

Scratchpad (`notepad-zero`), a Notepad++-style editor shipped two ways from one React + TypeScript + Monaco UI:

* **Web (`apps/web`)**: Vite PWA hosted on Vercel with File System Access API open/save, IndexedDB session restore,
  browser-side linters, CSV/JSON/Markdown/X12 viewers, and `.env` editing. No server component, no analytics, and a
  CSP with `connect-src 'self'`: files stay on the user's machine.
* **Desktop (`apps/desktop`)**: Tauri 2 Windows-first app adding native file I/O behind a picked-paths scope in Rust,
  parallel find/replace in files, PowerShell runner and PSScriptAnalyzer worker, `.NET 10` ScriptDom/SqlClient sidecar,
  and a Windows environment-variable editor.

## Layout

```
packages/core          React UI, Monaco setup, EditorController, viewers, grid worker, session, commands, settings
packages/lint-web      Browser linters: T-SQL, PowerShell, JSON/JSONL, CSV, .env, Markdown, YAML
apps/web               Web host (FSA + IndexedDB providers), PWA manifest, Playwright E2E (apps/web/e2e)
apps/desktop           Desktop host (Tauri providers in src/platform.ts)
apps/desktop/src-tauri Tauri app crate (commands, scope, events) + native/ (Tauri-free logic, unit-tested)
sidecar                .NET 10 JSON-RPC sidecar (ScriptDom, SqlClient) + MSTest project
scripts                Fixture generator (scripts/generate-fixtures.mjs)
docs                   Getting started and Features pages; docs/capture retakes their screenshots
```

README's "Repository layout" and "Architecture notes" cover the full structure.

## Conventions that matter here

* **The UI never calls a platform API directly.** All host capabilities go through the provider interfaces in
  `packages/core/src/providers/index.ts`; `apps/web/src/platform.ts` and `apps/desktop/src/platform.ts` implement them.
* **Encoding and EOL logic lives once in core** (`packages/core/src/text/encoding.ts`). Providers move raw bytes
  (`readBytes`/`writeBytes`); the Rust crate mirrors the same rules for multi-file find/replace.
* **Display settings (`theme`, `header`, `density`, `textSize`, `buttonSize`)** live in `settings.json` (`packages/core/src/settings/settings.ts`),
  normalized by `normalizeDisplay()` in `packages/core/src/settings/display.ts`. Because `settings.json` loads
  asynchronously (IndexedDB on web, file on desktop), `applyDisplay()` also writes a copy to `localStorage` under
  `scratchpad:display`, and `applyStoredDisplay()` applies it synchronously before React renders.
* **Colours and fonts come from `packages/core/src/palette.css`**, shared verbatim with ZipToContext and the owner's
  other apps. `packages/core/src/styles.css` maps them onto `--bg`, `--fg`, etc., and `EditorController.defineMonacoTheme`
  reads those computed CSS variables into Monaco.
* **The look and menus follow md-notebook**: `packages/core/src/looks.css` (Terminal, Paper, Fluent) and `chrome.css` are
  shared with the owner's other apps, and every dialog calls `useBackToClose` (`.claude/rules/shared-files.md`).
* **Layouts** (`layout`, `markdownLayout`, `smallLayout` in `settings.json`): `packages/core/src/settings/layout.ts` decides
  what is shown and `ui/layouts/` draws it. `EditorArea` keeps its place in `App.tsx` in every layout, since remounting it
  rebuilds Monaco. Use `shownViewMode()` for display, not `tab.viewMode`: Folded shows Both as text.
* **Commands and shortcuts live in `packages/core/src/commands/builtin.ts`.** Every new setting or action gets a
  command there so the command palette (`Ctrl+Shift+P`, and `Ctrl+K` or `/` outside the editor) can reach it. `F1` opens the Keyboard Shortcuts dialog
  (matching the owner's other apps, not VS Code's palette), and `?` does outside the editor; `Ctrl+Shift+V` toggles preview. Menus open with `Alt` and
  their letter (`MenuBar.tsx`).
* **Grid work stays in `packages/core/src/grid/dataWorker.ts`** (PapaParse, JSON flatten, sort, filter, stats, export);
  the UI pages 256-row blocks into `@tanstack/react-virtual`.
* **Desktop file scope is enforced in Rust.** No Tauri `fs` or `shell` plugin permissions are granted to the webview;
  every file command checks the runtime picked-paths allow-list.
* **No organization or secrets are built in.** Azure DevOps work-item links stay inactive until `azureDevOps.organization`
  and `.project` are set in `settings.json`. PowerShell run history stays in memory only and is never written to disk.

## Things that will bite you

* **Use `pnpm` (v10), not `npm`.** This is a pnpm workspace (`pnpm-workspace.yaml`).
* **Pre-paint display settings run in `mountScratchpad`**, not an inline `<script>` in `index.html`: `vercel.json`
  sets `script-src 'self' 'wasm-unsafe-eval'` with no `'unsafe-inline'`, so inline HTML scripts are blocked by CSP.
* **Monaco refuses 3-digit hex and CSS variables.** `defineMonacoTheme` expands `#fff`/`#000` from `palette.css` to
  `#rrggbb`, and `DEFAULT_SETTINGS.fontFamily` spells out `--font-mono` literally.
* **Every UI font size uses `calc(<n>px * var(--text-scale))` and spacing uses `calc(<n>px * var(--density))`.**
  Button size (`:root[data-buttons="medium"]` and `:root[data-buttons="small"]`) rules sit at the end of
  `packages/core/src/styles.css` so they outrank density and coarse-pointer rules.
* **Playwright builds and previews `apps/web`** on port 4173 (`apps/web/playwright.config.ts`). Clearing browser state
  in E2E tests must clear IndexedDB, OPFS, and `localStorage` so stored display settings do not bleed across tests.
* **Sidecar bundling avoids `externalBin`.** `apps/desktop/src-tauri/tauri.bundle.json` bundles `sidecar/publish` only
  for installer builds so dev builds do not need a 60 MB `dotnet publish` first.

## Rules for single areas

Display settings (and the standard shared across the owner's apps), display CSS/theming, privacy/CSP, and shared
files each have a rule in `.claude/rules/`, which loads when Claude opens a file it covers.

## Testing

```bash
pnpm typecheck          # tsc --noEmit across core, lint-web, web, desktop
pnpm test               # Vitest (packages/core + packages/lint-web)
pnpm build              # apps/web/dist (what Vercel serves)
pnpm build:desktop-ui   # apps/desktop/dist (Tauri frontend)
pnpm e2e                # Playwright web E2E against built apps/web (PORT picks the port, 4173 by default)
pnpm test:rust          # cargo test (native + app crate)
pnpm test:sidecar       # dotnet test (MSTest)
```

With Chromium outside Playwright's store: `CHROMIUM_PATH=/path/to/chrome pnpm e2e`.
`PW_CHANNEL=msedge pnpm e2e` runs the suite in installed Edge, as the Windows CI job does (`.github/workflows/ci.yml`).

## Style

* Comments explain *why*, not *what*.
* UI text in clear American English.
* Keep dependencies minimal; add one only for a real reason.

## Editing this file

* Keep it under 200 lines. Each line should be something Claude would get wrong without it; explanations of how the
  code works belong in `README.md` or the code.
* Add a line after a repeated mistake or a review catch, written as a concrete, checkable instruction. Delete lines
  that are stale or contradict another.
* A rule for one area goes in `.claude/rules/<topic>.md` with `paths:` frontmatter; a multi-step procedure goes in a
  skill; a rule that must never bend goes in a hook or a permission rule.
* Do not add capitals for emphasis: they make Claude over-apply a rule.
