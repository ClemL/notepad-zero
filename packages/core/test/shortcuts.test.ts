import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../src/commands/registry";
import { formatKey, formatKeys } from "../src/commands/keys";

describe("formatKey", () => {
  it("writes keys as the menus and tooltips show them", () => {
    expect(formatKey("ctrl+shift+p")).toBe("Ctrl+Shift+P");
    expect(formatKey("alt+arrowup")).toBe("Alt+Up");
    expect(formatKey("ctrl+=")).toBe("Ctrl+=");
    expect(formatKey("ctrl++")).toBe("Ctrl++");
    expect(formatKey("f1")).toBe("F1");
    expect(formatKey("escape")).toBe("Esc");
  });
  it("joins several keys with commas and a final or", () => {
    expect(formatKeys([])).toBe("");
    expect(formatKeys(["ctrl+n"])).toBe("Ctrl+N");
    expect(formatKeys(["ctrl+n", "alt+n"])).toBe("Ctrl+N or Alt+N");
    expect(formatKeys(["ctrl+tab", "ctrl+pagedown", "f6"])).toBe("Ctrl+Tab, Ctrl+PageDown or F6");
  });
});

describe("shortcutsFor and withKey", () => {
  const registry = () => {
    const r = new CommandRegistry();
    r.register([
      { id: "file.new", title: "New", keys: ["ctrl+n", "alt+n"], run: () => {} },
      { id: "search.find", title: "Find", hint: ["ctrl+f"], run: () => {} },
      { id: "file.reload", title: "Reload", run: () => {} },
    ]);
    r.applyKeybindings([]);
    return r;
  };

  it("shows bindings, else the editor's own keys, else nothing", () => {
    const r = registry();
    expect(r.shortcutsFor("file.new")).toEqual(["ctrl+n", "alt+n"]);
    expect(r.shortcutsFor("search.find")).toEqual(["ctrl+f"]);
    expect(r.shortcutsFor("file.reload")).toEqual([]);
  });

  it("never binds a hint: Monaco keeps the key", () => {
    const r = registry();
    const e = { key: "f", code: "KeyF", ctrlKey: true, shiftKey: false, altKey: false, metaKey: false } as KeyboardEvent;
    expect(r.match(e)).toBeUndefined();
  });

  it("follows keybindings.json", () => {
    const r = registry();
    r.applyKeybindings([{ key: "ctrl+alt+f", command: "search.find" }, { key: "", command: "-file.new" }]);
    expect(r.shortcutsFor("search.find")).toEqual(["ctrl+alt+f"]);
    expect(r.withKey("New tab", "file.new")).toBe("New tab");
  });

  it("names every key in a tooltip", () => {
    const r = registry();
    expect(r.withKey("New tab", "file.new")).toBe("New tab (Ctrl+N or Alt+N)");
    expect(r.withKey("Find", "search.find")).toBe("Find (Ctrl+F)");
    expect(r.withKey("Reload", "file.reload")).toBe("Reload");
  });
});
