import type { EditorController } from "./controller";

/**
 * Line bookmarks (spec §4.2, P1): Ctrl+F2 toggle, F2/Shift+F2 navigate.
 * Stored as model decorations so they survive tab switches and show in split panes.
 */
export class BookmarkManager {
  private readonly ids = new Map<string, string[]>();
  constructor(private readonly c: EditorController) {}

  private lines(tabId: string): number[] {
    const model = this.c.models.get(tabId);
    if (!model) return [];
    return (this.ids.get(tabId) ?? [])
      .map((id) => model.getDecorationRange(id)?.startLineNumber)
      .filter((l): l is number => typeof l === "number")
      .sort((a, b) => a - b);
  }

  private setLines(tabId: string, lines: number[]): void {
    const model = this.c.models.get(tabId);
    if (!model) return;
    const m = this.c.monaco;
    const next = model.deltaDecorations(this.ids.get(tabId) ?? [], [...new Set(lines)].map((l) => ({
      range: new m.Range(l, 1, l, 1),
      options: {
        isWholeLine: true,
        glyphMarginClassName: "sp-bookmark-glyph",
        className: "sp-bookmark-line",
        stickiness: m.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        overviewRuler: { color: "#3794ff", position: m.editor.OverviewRulerLane.Left },
      },
    })));
    this.ids.set(tabId, next);
  }

  toggle(): void {
    const ed = this.c.activeEditor;
    const id = this.c.focusedTabId;
    if (!ed || !id) return;
    const line = ed.getPosition()?.lineNumber ?? 1;
    const cur = this.lines(id);
    this.setLines(id, cur.includes(line) ? cur.filter((l) => l !== line) : [...cur, line]);
  }

  next(dir: 1 | -1): void {
    const ed = this.c.activeEditor;
    const id = this.c.focusedTabId;
    if (!ed || !id) return;
    const lines = this.lines(id);
    if (!lines.length) { this.c.toast("No bookmarks in this tab."); return; }
    const line = ed.getPosition()?.lineNumber ?? 1;
    const target = dir === 1 ? lines.find((l) => l > line) ?? lines[0] : [...lines].reverse().find((l) => l < line) ?? lines[lines.length - 1];
    ed.setPosition({ lineNumber: target, column: 1 });
    ed.revealLineInCenterIfOutsideViewport(target);
  }

  clear(): void {
    const id = this.c.focusedTabId;
    if (id) this.setLines(id, []);
  }

  /** Bookmarks every line containing the term (Notepad++ "Mark All" with "Bookmark line"). Returns the match count. */
  markAll(term: string, opts: { isRegex?: boolean; matchCase?: boolean; wholeWord?: boolean } = {}): number {
    const id = this.c.focusedTabId;
    const model = id ? this.c.models.get(id) : undefined;
    if (!id || !model || !term) return 0;
    const matches = model.findMatches(term, false, !!opts.isRegex, !!opts.matchCase, opts.wholeWord ? "`~!@#$%^&*()-=+[{]}\\|;:'\",.<>/? \t" : null, false);
    this.setLines(id, [...this.lines(id), ...matches.map((m) => m.range.startLineNumber)]);
    return matches.length;
  }

  /** Copies or deletes bookmarked lines (Notepad++ Search > Bookmark submenu). */
  bookmarkedText(): string {
    const id = this.c.focusedTabId;
    const model = id ? this.c.models.get(id) : undefined;
    if (!id || !model) return "";
    return this.lines(id).map((l) => model.getLineContent(l)).join("\n");
  }

  removeBookmarkedLines(): void {
    const id = this.c.focusedTabId;
    const model = id ? this.c.models.get(id) : undefined;
    if (!id || !model) return;
    const m = this.c.monaco;
    const lines = this.lines(id).reverse();
    model.pushEditOperations([], lines.map((l) => ({
      range: l < model.getLineCount() ? new m.Range(l, 1, l + 1, 1) : new m.Range(Math.max(1, l - 1), l > 1 ? model.getLineMaxColumn(l - 1) : 1, l, model.getLineMaxColumn(l)),
      text: "",
    })), () => null);
    this.setLines(id, []);
  }

  forget(tabId: string): void {
    this.ids.delete(tabId);
  }
}
