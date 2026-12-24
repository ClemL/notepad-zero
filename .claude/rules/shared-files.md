---
paths:
  - "packages/core/src/palette.css"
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
