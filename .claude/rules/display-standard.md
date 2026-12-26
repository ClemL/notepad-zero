---
paths:
  - "packages/core/src/settings/display.ts"
  - "packages/core/src/settings/settings.ts"
  - "packages/core/src/ui/DisplaySettings.tsx"
  - "packages/core/src/editor/controller.ts"
  - "packages/core/src/commands/builtin.ts"
  - "packages/core/src/index.ts"
  - "packages/core/src/palette.css"
---

# Display settings: the standard shared by the owner's apps

The owner's apps (climbing-training, csv-analysis, md-notebook, release-logs, vercel-prompts, MtgaDash, ZipToContext,
notepad-zero) offer the same display settings in the same place. A change to the standard is made in all of them.

- One entry point: a gear in the header or menu bar named "Display settings" (`aria-label`), with a `title`
  listing what it holds.
- Sections in this order: Theme, (Layout, Header where applicable), Density, Text size, Button size, any app-specific
  display settings, (Install as an app where applicable), This screen, (Usage report where applicable), Keyboard
  shortcuts, Reset display settings.
- Keyboard shortcuts is a button that opens a dialog listing every shortcut by section; `F1` opens it too.
- Themes start with the shared five, in this order and with these ids: System (`system`, the default:
  Light or Dark by the device), Light (`light`), Dark (`dark`), OLED (`oled`) and High contrast
  (`contrast`). Any app-specific looks follow.
- The shared five take their colours from `palette.css` (`--{light,dark,oled,contrast}-*` tokens),
  identical across the repos; each app maps its own variable names onto them. Change a colour
  there in every copy, and keep text at 4.5:1 (High contrast 7:1) on its background.
- Fonts are the system's: `var(--font-sans)` (Segoe UI Variable) for the interface and
  `var(--font-mono)` (Cascadia Code, Consolas) for code, both from `palette.css`. No web fonts.
- The app's own looks follow the shared five, in this order: Terminal (`terminal`), Paper (`paper`) and Fluent
  (`fluent`), from `looks.css`.
- Header, after Theme: Standard (`standard`, the default) or Compact (`compact`), set as `data-header` before first
  paint.
- The command palette opens from the header's search box and with `Ctrl+K` or `Ctrl+Shift+P`, and lists every action
  with its key. A new action or setting is also a palette command.
- Density ids are `compact`, `normal` (the default) and `cozy`; labels Compact, Normal, Cozy.
- Text sizes are `75`, `90`, `100` (the default), `115` and `130`.
- Button size, right after Text size: ids `auto` (the default: density and pointer decide), `medium` (32px cap)
  and `small` (24px, the WCAG 2.2 minimum), set as `data-buttons` before first paint.
- Renaming a stored id needs a migration wherever the setting is read so a saved value keeps working; test it.

Here: the gear is `DisplaySettingsButton` at the end of `MenuBar`, opening `DisplaySettingsDialog`. Its sections run
Theme, Layout, Header, Density, Text size, Button size, Markdown files, Small screens, This screen, Keyboard shortcuts,
and Reset display settings. System follows
the device between Light and Dark, and Monaco's editor theme reads the same CSS variables. Every display option also
has a command in `packages/core/src/commands/builtin.ts`.
