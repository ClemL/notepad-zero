---
paths:
  - "packages/core/src/palette.css"
  - "packages/core/src/looks.css"
  - "packages/core/src/chrome.css"
  - "packages/core/src/ui/backToClose.ts"
---

# Files shared with the owner's other apps

- `packages/core/src/palette.css` (the shared themes' colour tokens and the system font stacks, variables only) is
  shared verbatim with ZipToContext and the owner's other apps:
  - csv-analysis, md-notebook, release-logs, and ZipToContext as `app/palette.css`
  - Execution-plan-analyzer as `apps/web/src/palette.css`
  - excel-lite as `src/palette.css`
  - notepad-zero as `packages/core/src/palette.css`

Keep every copy byte-identical (`sha1sum palette.css`) and variables-only on `:root`. Never edit a colour or font token
here for notepad-zero alone; update every copy together, keeping text at 4.5:1 (High contrast 7:1) on its background.

## The md-notebook look

md-notebook is the reference for how the owner's apps look and work. Execution-plan-analyzer, excel-lite,
Local-zero-sql and notepad-zero share these files; a change to one is made in all four:

- `packages/core/src/looks.css`: the colours and fonts of Terminal, Paper and Fluent (`--terminal-*`, `--paper-*`, `--fluent-*`), taken from
  md-notebook's `app/themes.css`. Variables only; the app's own stylesheet maps them, as it maps `palette.css`.
- `packages/core/src/chrome.css`: the header's search box, the command palette, the skip link and `kbd`, drawn from `--ui-*`
  variables the app sets.
- `packages/core/src/ui/backToClose.ts`: Back closes an open menu or dialog; md-notebook's `app/backToClose.ts` without its
  `"use client"` line. A new menu or dialog calls `useBackToClose(open, close)`.
