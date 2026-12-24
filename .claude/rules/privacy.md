---
paths:
  - "vercel.json"
  - "apps/web/index.html"
  - "apps/desktop/index.html"
  - "apps/desktop/src-tauri/tauri.conf.json"
  - "packages/core/src/settings/settings.ts"
  - "packages/core/src/settings/display.ts"
---

# Privacy and the Content-Security-Policy

Nothing the user opens, pastes, or types leaves the machine: the web build has no server component, no API routes, no
analytics, and `connect-src 'self'` in `vercel.json`. A new outside host in the CSP or any network fetch is a decision
for the owner, not a change to make in passing.

* **Web CSP lives in `vercel.json`** (`script-src 'self' 'wasm-unsafe-eval'`, `connect-src 'self'`,
  `frame-ancestors 'none'`). Do not add `'unsafe-inline'` to `script-src`; pre-paint display settings run from the
  module entry point (`applyStoredDisplay()` in `packages/core/src/index.ts`), not an inline script in `index.html`.
* **Desktop CSP lives in `apps/desktop/src-tauri/tauri.conf.json`**, and the webview receives no Tauri `fs` or `shell`
  plugin permissions: Rust enforces a picked-paths allow-list on every file command.
* **Sensitive data stays local and unlogged.** Environment values, file contents, and SQL results are never logged;
  helper stderr is drained and discarded; PowerShell run history stays in memory only; no Azure DevOps organization or
  project is built into the repository.
