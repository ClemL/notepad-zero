import type { AppState, Tab } from "../session/store";
import type { LayoutId } from "./display";
import type { Settings } from "./settings";
import type { ViewMode } from "../providers";

/** A folded phone: the same width at which the menus start opening across the bar. */
export const SMALL_SCREEN = "(max-width: 640px)";

const GRID_LANGUAGES = ["csv", "tsv", "json", "jsonl"];

export const isGridLanguage = (language: string): boolean => GRID_LANGUAGES.includes(language);

/** The arrangement on screen: a small screen shows Folded unless Display settings keep the chosen layout there. */
export function shownLayout(s: Pick<AppState, "smallScreen" | "settings">): LayoutId | "folded" {
  return s.smallScreen && s.settings.smallLayout === "folded" ? "folded" : s.settings.layout;
}

/** The view of a tab on screen. Folded has no room for two panes, so Both shows the text. */
export function shownViewMode(tab: Pick<Tab, "viewMode">, folded: boolean): ViewMode {
  return folded && tab.viewMode === "split" ? "edit" : tab.viewMode;
}

/** Whether these settings show a language's source and its rendering together from the start. */
export function opensInBoth(language: string, s: Pick<Settings, "layout" | "markdownLayout">): boolean {
  return (language === "markdown" && s.markdownLayout === "write") || (s.layout === "data" && isGridLanguage(language));
}

/** What the view switch calls a tab's three views. */
export function viewLabels(language: string): Record<ViewMode, string> {
  if (language === "markdown") return { edit: "Write", split: "Both", preview: "Read" };
  if (isGridLanguage(language)) return { edit: "Text", split: "Both", preview: "Grid" };
  return { edit: "Text", split: "Both", preview: "Preview" };
}
