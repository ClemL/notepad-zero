import type { EncodingName, Eol, Shell } from "../providers";
import { DEFAULT_ARRANGEMENT, DEFAULT_BUTTON_SIZE, normalizeArrangement, normalizeDisplay, type ButtonSizeId, type DensityId, type HeaderId, type LayoutId, type MarkdownLayoutId, type SmallLayoutId, type TextSizeId, type ThemeId } from "./display";

export type RuleLevel = "off" | "error" | "warning" | "info" | "hint";

export interface Keybinding {
  /** e.g. "ctrl+shift+p", "f5", "alt+z". Prefix with "-" in `command` to remove a default binding. */
  key: string;
  command: string;
}

export interface Settings {
  /** Display settings (the gear): "system" (the default), "light", "dark", "oled", "contrast", "terminal", "paper" or "fluent". */
  theme: ThemeId;
  /** "standard" or "compact": the height of the menu and tab bars. */
  header: HeaderId;
  /** "compact", "normal" or "cozy": the interface's padding. */
  density: DensityId;
  /** "75" to "130": the interface's text and the editor's font, as a percentage of fontSize. */
  textSize: TextSizeId;
  /** "auto", "medium" or "small": button and control height (32px cap for Medium, 24px min for Small). */
  buttonSize: ButtonSizeId;
  /** "tabs", "list" (Document list) or "data" (Text and grid). */
  layout: LayoutId;
  /** Markdown files: "write" (text and page side by side, with a toolbar) or "plain". */
  markdownLayout: MarkdownLayoutId;
  /** Up to 640 pixels wide: "folded" or "same" (the layout above). */
  smallLayout: SmallLayoutId;
  fontFamily: string;
  fontSize: number;
  wordWrap: boolean;
  minimap: boolean;
  renderWhitespace: boolean;
  showEol: boolean;
  tabSize: number;
  insertSpaces: boolean;
  /** Files above this open in read-only, virtualized large-file mode (spec §1.4). Measure and adjust. */
  largeFileThresholdMB: number;
  sessionSaveIntervalSec: number;
  defaultEol: Eol;
  defaultEncoding: EncodingName;
  jsonAllowComments: boolean;
  lint: { enabled: boolean; debounceMs: number; rules: Record<string, RuleLevel> };
  grid: { previewRowCap: number; flattenJson: boolean };
  run: { shell: Shell; loadProfile: boolean; executionPolicyBypass: boolean; promptForParameters: boolean; historyLimit: number };
  /** Tail mode: how often to check a followed file for appended data. */
  tail: { intervalMs: number };
  azureDevOps: { linkWorkItems: boolean; organization: string; project: string };
  recentLimit: number;
  keybindings: Keybinding[];
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "system",
  header: "standard",
  density: "normal",
  textSize: "100",
  buttonSize: DEFAULT_BUTTON_SIZE,
  ...DEFAULT_ARRANGEMENT,
  // palette.css's --font-mono, spelled out: Monaco takes a font list, not a CSS variable.
  fontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, Menlo, "Liberation Mono", monospace',
  fontSize: 14,
  wordWrap: false,
  minimap: true,
  renderWhitespace: false,
  showEol: false,
  tabSize: 4,
  insertSpaces: true,
  largeFileThresholdMB: 20,
  sessionSaveIntervalSec: 5,
  defaultEol: "CRLF",
  defaultEncoding: "utf-8",
  jsonAllowComments: false,
  lint: { enabled: true, debounceMs: 750, rules: {} },
  grid: { previewRowCap: 200_000, flattenJson: true },
  run: { shell: "pwsh", loadProfile: false, executionPolicyBypass: false, promptForParameters: true, historyLimit: 20 },
  tail: { intervalMs: 1000 },
  azureDevOps: { linkWorkItems: true, organization: "", project: "" },
  recentLimit: 20,
  keybindings: [],
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Deep-merges user settings over defaults, ignoring unknown keys and wrong types. */
export function mergeSettings(user: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const merge = (b: unknown, u: unknown): unknown => {
    if (u === undefined) return b;
    if (isObj(b) && isObj(u)) {
      const out: Record<string, unknown> = { ...b };
      for (const k of Object.keys(u)) {
        if (!(k in b)) continue; // unknown keys are ignored (lint.rules is copied wholesale below)
        out[k] = merge((b as Record<string, unknown>)[k], u[k]);
      }
      return out;
    }
    if (Array.isArray(b)) return Array.isArray(u) ? u : b;
    return typeof u === typeof b ? u : b;
  };
  const merged = merge(base, user) as Settings;
  // A display value this version does not know (a typo, or one from a newer version) falls back to its default.
  Object.assign(merged, normalizeDisplay(merged), normalizeArrangement(merged));
  if (isObj(user) && isObj(user.lint) && isObj((user.lint as Record<string, unknown>).rules)) {
    merged.lint = { ...merged.lint, rules: { ...(user.lint as { rules: Record<string, RuleLevel> }).rules } };
  }
  return merged;
}
