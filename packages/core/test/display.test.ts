import { describe, expect, it } from "vitest";
import { DENSITIES, normalizeDisplay, shownTheme, TEXT_SIZES, THEMES } from "../src/settings/display";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/settings/settings";

describe("display settings", () => {
  it("are the shared themes, densities and text sizes, in the standard order", () => {
    expect(THEMES.map((t) => t.label)).toEqual(["System", "Light", "Dark", "OLED", "High contrast"]);
    expect(THEMES.map((t) => t.id)).toEqual(["system", "light", "dark", "oled", "contrast"]);
    expect(DENSITIES.map((d) => d.id)).toEqual(["compact", "normal", "cozy"]);
    expect([...TEXT_SIZES]).toEqual(["75", "90", "100", "115", "130"]);
  });

  it("default to System, Normal and 100%, and System shows Light or Dark by the device", () => {
    expect([DEFAULT_SETTINGS.theme, DEFAULT_SETTINGS.density, DEFAULT_SETTINGS.textSize]).toEqual(["system", "normal", "100"]);
    expect(shownTheme("system", true)).toBe("dark");
    expect(shownTheme("system", false)).toBe("light");
    expect(shownTheme("oled", false)).toBe("oled");
  });

  it("keep a saved Dark or Light, and drop values they do not know", () => {
    expect(mergeSettings({ theme: "light" }).theme).toBe("light");
    expect(mergeSettings({ theme: "dark" }).theme).toBe("dark");
    const odd = mergeSettings({ theme: "solarized", density: "roomy", textSize: "200" });
    expect([odd.theme, odd.density, odd.textSize]).toEqual(["system", "normal", "100"]);
    expect(normalizeDisplay(null)).toEqual({ theme: "system", density: "normal", textSize: "100" });
  });

  it("use the shared system fonts", () => {
    expect(DEFAULT_SETTINGS.fontFamily.startsWith('"Cascadia Code"')).toBe(true);
  });
});
