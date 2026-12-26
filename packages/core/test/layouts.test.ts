import { describe, expect, it } from "vitest";
import { jsonLine } from "../src/grid/jsonLine";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/settings/settings";
import { toggleTaskLine } from "../src/text/markdownOps";
import { opensInBoth, shownLayout, shownViewMode } from "../src/settings/layout";

describe("layouts", () => {
  it("default to Tabs, with Markdown as Write and read and small screens as Folded; unknown values fall back", () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ layout: "tabs", markdownLayout: "write", smallLayout: "folded" });
    expect(mergeSettings({ layout: "list", markdownLayout: "plain", smallLayout: "same" })).toMatchObject({ layout: "list", markdownLayout: "plain", smallLayout: "same" });
    expect(mergeSettings({ layout: "grid", markdownLayout: "", smallLayout: "tiny" })).toMatchObject({ layout: "tabs", markdownLayout: "write", smallLayout: "folded" });
  });

  it("show Folded on a small screen only, unless the chosen layout is kept there", () => {
    const list = mergeSettings({ layout: "list" });
    expect(shownLayout({ smallScreen: false, settings: list })).toBe("list");
    expect(shownLayout({ smallScreen: true, settings: list })).toBe("folded");
    expect(shownLayout({ smallScreen: true, settings: { ...list, smallLayout: "same" } })).toBe("list");
    expect(shownViewMode({ viewMode: "split" }, true)).toBe("edit");
    expect(shownViewMode({ viewMode: "split" }, false)).toBe("split");
    expect(shownViewMode({ viewMode: "preview" }, true)).toBe("preview");
  });

  it("open Markdown, and in Text and grid also data, with both views", () => {
    const s = DEFAULT_SETTINGS;
    expect([opensInBoth("markdown", s), opensInBoth("csv", s), opensInBoth("sql", s)]).toEqual([true, false, false]);
    expect(opensInBoth("jsonl", { ...s, layout: "data" })).toBe(true);
    expect(opensInBoth("markdown", { ...s, markdownLayout: "plain" })).toBe(false);
  });
});

describe("toggleTaskLine", () => {
  it("ticks, clears and adds a box, keeping the indent and the marker", () => {
    expect(toggleTaskLine("- [ ] send")).toBe("- [x] send");
    expect(toggleTaskLine("  * [X] send")).toBe("  * [ ] send");
    expect(toggleTaskLine("1. send")).toBe("1. [ ] send");
    expect(toggleTaskLine("  send")).toBe("  - [ ] send");
    expect(toggleTaskLine("")).toBe("- [ ] ");
    expect(toggleTaskLine("- [link](x)")).toBe("- [ ] [link](x)");
  });
});

describe("jsonLine", () => {
  const text = '{\n  "a,]": "x\\"}",\n  "rows": [\n    { "id": 1,\n      "tags": ["p", "q"] },\n    {\n      "id": 2\n    }\n  ]\n}';
  it("finds the line of a nested value past strings that hold brackets and quotes", () => {
    expect(jsonLine(text, [])).toBe(1);
    expect(jsonLine(text, ["a,]"])).toBe(2);
    expect(jsonLine(text, ["rows", 0, "id"])).toBe(4);
    expect(jsonLine(text, ["rows", 0, "tags", 1])).toBe(5);
    expect(jsonLine(text, ["rows", 1])).toBe(6);
    expect(jsonLine(text, ["rows", 1, "id"])).toBe(7);
  });
  it("stops at the deepest part that exists", () => {
    expect(jsonLine(text, ["rows", 1, "missing"])).toBe(6);
    expect(jsonLine(text, ["rows", 9])).toBe(3);
    expect(jsonLine("[1, 2]", ["x"])).toBe(1);
  });
});
