---
paths:
  - "packages/core/src/styles.css"
  - "packages/core/src/palette.css"
  - "packages/core/src/settings/display.ts"
  - "packages/core/src/settings/settings.ts"
  - "packages/core/src/ui/DisplaySettings.tsx"
  - "packages/core/src/editor/controller.ts"
  - "packages/core/test/display.test.ts"
  - "apps/web/e2e/display.spec.ts"
---

# Display settings, sizes and themes

* **Every UI font size is `calc(<n>px * var(--text-scale))`** and every padding uses `calc(<n>px * var(--density))`.
  The Monaco editor and diff view scale their `fontSize` with `textScale(settings.textSize)`.
* **Cozy density and coarse pointers enlarge controls** (36px at Cozy, 44px on a touch screen under
  `@media (hover: none), (pointer: coarse)`), unless Display settings → Button size is Medium (32px cap) or Small
  (24px, WCAG 2.2 2.5.8 minimum). The `:root[data-buttons="medium"]` and `:root[data-buttons="small"]` rules sit at the
  end of `packages/core/src/styles.css` and must outrank density and touch rules.
* **Display settings are applied before first paint** by `applyStoredDisplay()` in `packages/core/src/index.ts`, reading
  `scratchpad:display` from `localStorage` before React renders and before `settings.json` loads asynchronously.
  Updating how a display setting is stored or defaulted requires keeping `normalizeDisplay`, `applyDisplay`,
  `DEFAULT_SETTINGS`, `EditorController.applyTheme`, and `DisplaySettings.tsx` in sync.
* **Light, Dark, OLED and High contrast take their colours from `packages/core/src/palette.css`**, shared verbatim with
  the owner's other apps and mapped onto `--bg`, `--fg`, etc. in `packages/core/src/styles.css`. Never edit a colour in
  `palette.css` for this app alone. System resolves to `light` or `dark` in `applyDisplay`, and
  `EditorController.defineMonacoTheme` mirrors those computed colours into Monaco (expanding 3-digit hex to `#rrggbb`).
