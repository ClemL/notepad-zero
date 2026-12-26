// Display settings: the theme, header, density, text size and button size every one of the owner's apps offers, with the
// same ids, labels and order. They live in settings.json with the rest, which loads asynchronously (IndexedDB on the
// web, a file on the desktop), so a copy is kept in localStorage and applied before the app first renders.

export const THEMES = [
  { id: "system", label: "System", tip: "Light or dark, following the device setting" },
  { id: "light", label: "Light", tip: "Dark text on a light background" },
  { id: "dark", label: "Dark", tip: "Light text on a dark background" },
  { id: "oled", label: "OLED", tip: "True black for AMOLED screens, with dimmed text" },
  { id: "contrast", label: "High contrast", tip: "Black on white, strong borders and focus rings" },
  { id: "terminal", label: "Terminal", tip: "md-notebook's original: blue-black with fixed-width type" },
  { id: "paper", label: "Paper", tip: "Warm paper with a rust accent" },
  { id: "fluent", label: "Fluent", tip: "Neutral gray with a violet accent, as in Teams" },
] as const;
export const HEADERS = [
  { id: "standard", label: "Standard", tip: "The menus, the search box and the tabs at full height" },
  { id: "compact", label: "Compact", tip: "Slimmer menu and tab bars, with the search box as an icon" },
] as const;
export const DENSITIES = [
  { id: "compact", label: "Compact" },
  { id: "normal", label: "Normal" },
  { id: "cozy", label: "Cozy" },
] as const;
export const TEXT_SIZES = ["75", "90", "100", "115", "130"] as const;
export const BUTTON_SIZES = [
  { id: "auto", label: "Auto", tip: "Set by density and the screen: 44px tall on a touch screen" },
  { id: "medium", label: "Medium", tip: "No taller than about 32px, even on a touch screen or at Cozy" },
  { id: "small", label: "Small", tip: "About 24px tall, the smallest target the accessibility guidelines allow" },
] as const;

/** How the window is arranged. Kept in settings.json only: nothing is drawn before it has loaded. */
export const LAYOUTS = [
  { id: "tabs", label: "Tabs", tip: "The menus, a row of tabs and the editor" },
  { id: "list", label: "Document list", tip: "The open files down the left side, each with its first line" },
  { id: "data", label: "Text and grid", tip: "One bar, and CSV or JSON as text and grid side by side" },
] as const;
export const MARKDOWN_LAYOUTS = [
  { id: "write", label: "Write and read", tip: "Text and page side by side, with a Markdown toolbar under them" },
  { id: "plain", label: "Like other files", tip: "Opens as text, with no toolbar" },
] as const;
export const SMALL_LAYOUTS = [
  { id: "folded", label: "Folded", tip: "Up to 640 pixels wide: a file switcher, a row of extra keys, and wrapped lines" },
  { id: "same", label: "Same layout", tip: "The layout chosen above at every width" },
] as const;
export type LayoutId = (typeof LAYOUTS)[number]["id"];
export type MarkdownLayoutId = (typeof MARKDOWN_LAYOUTS)[number]["id"];
export type SmallLayoutId = (typeof SMALL_LAYOUTS)[number]["id"];

export interface Arrangement { layout: LayoutId; markdownLayout: MarkdownLayoutId; smallLayout: SmallLayoutId }
export const DEFAULT_ARRANGEMENT: Arrangement = { layout: "tabs", markdownLayout: "write", smallLayout: "folded" };

export type ThemeId = (typeof THEMES)[number]["id"];
export type ShownTheme = Exclude<ThemeId, "system">;
export type HeaderId = (typeof HEADERS)[number]["id"];
export type DensityId = (typeof DENSITIES)[number]["id"];
export type TextSizeId = (typeof TEXT_SIZES)[number];
export type ButtonSizeId = (typeof BUTTON_SIZES)[number]["id"];

export const DEFAULT_THEME: ThemeId = "system";
export const DEFAULT_HEADER: HeaderId = "standard";
export const DEFAULT_DENSITY: DensityId = "normal";
export const DEFAULT_TEXT_SIZE: TextSizeId = "100";
export const DEFAULT_BUTTON_SIZE: ButtonSizeId = "auto";

export interface Display {
  theme: ThemeId;
  header: HeaderId;
  density: DensityId;
  textSize: TextSizeId;
  buttonSize: ButtonSizeId;
}

const KEY = "scratchpad:display";
const DARK_QUERY = "(prefers-color-scheme: dark)";

const pick = <T extends string>(value: unknown, ids: readonly T[], fallback: T): T =>
  ids.includes(value as T) ? (value as T) : fallback;

/** A display from anything stored: an unknown value falls back to its default. */
export function normalizeDisplay(v: Partial<Record<keyof Display, unknown>> | null | undefined): Display {
  return {
    theme: pick(v?.theme, THEMES.map((t) => t.id), DEFAULT_THEME),
    header: pick(v?.header, HEADERS.map((h) => h.id), DEFAULT_HEADER),
    density: pick(v?.density, DENSITIES.map((d) => d.id), DEFAULT_DENSITY),
    textSize: pick(v?.textSize, TEXT_SIZES, DEFAULT_TEXT_SIZE),
    buttonSize: pick(v?.buttonSize, BUTTON_SIZES.map((b) => b.id), DEFAULT_BUTTON_SIZE),
  };
}

export function normalizeArrangement(v: Partial<Record<keyof Arrangement, unknown>>): Arrangement {
  return {
    layout: pick(v.layout, LAYOUTS.map((l) => l.id), DEFAULT_ARRANGEMENT.layout),
    markdownLayout: pick(v.markdownLayout, MARKDOWN_LAYOUTS.map((l) => l.id), DEFAULT_ARRANGEMENT.markdownLayout),
    smallLayout: pick(v.smallLayout, SMALL_LAYOUTS.map((l) => l.id), DEFAULT_ARRANGEMENT.smallLayout),
  };
}

/** The theme on screen: System shows Light or Dark by the device. */
export function shownTheme(theme: ThemeId, prefersDark: boolean): ShownTheme {
  if (theme !== "system") return theme;
  return prefersDark ? "dark" : "light";
}

export const isDark = (t: ShownTheme): boolean => t === "dark" || t === "oled" || t === "terminal" || t === "fluent";

export const textScale = (t: TextSizeId): number => Number(t) / 100;

function prefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(DARK_QUERY).matches;
}

/** Sets data-theme (always the shown one, so CSS needs no media query), data-header, data-density, data-text and data-buttons. */
export function applyDisplay(d: Display): ShownTheme {
  const shown = shownTheme(d.theme, prefersDark());
  if (typeof document === "undefined") return shown;
  const root = document.documentElement;
  root.dataset.theme = shown;
  if (d.header === DEFAULT_HEADER) delete root.dataset.header;
  else root.dataset.header = d.header;
  if (d.density === DEFAULT_DENSITY) delete root.dataset.density;
  else root.dataset.density = d.density;
  if (d.textSize === DEFAULT_TEXT_SIZE) delete root.dataset.text;
  else root.dataset.text = d.textSize;
  if (d.buttonSize === DEFAULT_BUTTON_SIZE) delete root.dataset.buttons;
  else root.dataset.buttons = d.buttonSize;
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    // Storage blocked: the next start paints the defaults until settings load.
  }
  return shown;
}

/** Applies the copy kept from last time, before anything renders. */
export function applyStoredDisplay(): Display {
  let stored: unknown = null;
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    stored = null;
  }
  const d = normalizeDisplay(stored as Partial<Record<keyof Display, unknown>> | null);
  applyDisplay(d);
  return d;
}

/** Calls back when the device switches between light and dark. Returns the unsubscribe function. */
export function onSchemeChange(cb: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const m = window.matchMedia(DARK_QUERY);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}
