import { afterEach, describe, expect, it } from "vitest";
import {
  applyDisplay,
  applyStoredDisplay,
  BUTTON_SIZES,
  DEFAULT_BUTTON_SIZE,
  DENSITIES,
  normalizeDisplay,
  shownTheme,
  TEXT_SIZES,
  THEMES,
} from "../src/settings/display";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/settings/settings";

const origDocument = globalThis.document;
const origLocalStorage = globalThis.localStorage;

afterEach(() => {
  if (origDocument === undefined) delete (globalThis as Record<string, unknown>).document;
  else Object.defineProperty(globalThis, "document", { value: origDocument, configurable: true, writable: true });
  if (origLocalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
  else Object.defineProperty(globalThis, "localStorage", { value: origLocalStorage, configurable: true, writable: true });
});

function installDomStub() {
  const dataset: Record<string, string | undefined> = {};
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "document", {
    value: { documentElement: { dataset } },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
    configurable: true,
    writable: true,
  });
  return { dataset, store };
}

describe("display settings", () => {
  it("are the shared themes, densities, text sizes and button sizes, in the standard order", () => {
    expect(THEMES.map((t) => t.label)).toEqual(["System", "Light", "Dark", "OLED", "High contrast", "Terminal", "Paper", "Fluent"]);
    expect(THEMES.map((t) => t.id)).toEqual(["system", "light", "dark", "oled", "contrast", "terminal", "paper", "fluent"]);
    expect(DENSITIES.map((d) => d.id)).toEqual(["compact", "normal", "cozy"]);
    expect([...TEXT_SIZES]).toEqual(["75", "90", "100", "115", "130"]);
    expect(BUTTON_SIZES.map((b) => b.id)).toEqual(["auto", "medium", "small"]);
    expect(BUTTON_SIZES.map((b) => b.label)).toEqual(["Auto", "Medium", "Small"]);
  });

  it("default to System, Normal, 100% and Auto, and System shows Light or Dark by the device", () => {
    expect([DEFAULT_SETTINGS.theme, DEFAULT_SETTINGS.density, DEFAULT_SETTINGS.textSize, DEFAULT_SETTINGS.buttonSize]).toEqual([
      "system",
      "normal",
      "100",
      DEFAULT_BUTTON_SIZE,
    ]);
    expect(shownTheme("system", true)).toBe("dark");
    expect(shownTheme("system", false)).toBe("light");
    expect(shownTheme("oled", false)).toBe("oled");
  });

  it("keep saved values, migrate stored objects without buttonSize, and drop values they do not know", () => {
    expect(mergeSettings({ theme: "light", buttonSize: "medium" })).toMatchObject({ theme: "light", buttonSize: "medium" });
    expect(mergeSettings({ theme: "dark", buttonSize: "small" })).toMatchObject({ theme: "dark", buttonSize: "small" });
    const odd = mergeSettings({ theme: "solarized", header: "tall", density: "roomy", textSize: "200", buttonSize: "huge" });
    expect([odd.theme, odd.density, odd.textSize, odd.buttonSize]).toEqual(["system", "normal", "100", "auto"]);
    expect(normalizeDisplay(null)).toEqual({ theme: "system", header: "standard", density: "normal", textSize: "100", buttonSize: "auto" });
    expect(normalizeDisplay({ theme: "dark", header: "standard", density: "compact", textSize: "115" })).toEqual({
      theme: "dark",
      header: "standard",
      density: "compact",
      textSize: "115",
      buttonSize: "auto",
    });
  });

  it("apply and restore data-buttons before paint, removing the attribute at Auto", () => {
    const { dataset, store } = installDomStub();
    applyDisplay({ theme: "dark", header: "standard", density: "cozy", textSize: "115", buttonSize: "small" });
    expect(dataset).toEqual({ theme: "dark", density: "cozy", text: "115", buttons: "small" });

    // Simulate a fresh page start reading the stored copy before settings.json loads.
    delete dataset.theme;
    delete dataset.density;
    delete dataset.text;
    delete dataset.buttons;
    const restored = applyStoredDisplay();
    expect(restored).toEqual({ theme: "dark", header: "standard", density: "cozy", textSize: "115", buttonSize: "small" });
    expect(dataset).toEqual({ theme: "dark", density: "cozy", text: "115", buttons: "small" });

    applyDisplay({ theme: "dark", header: "compact", density: "normal", textSize: "100", buttonSize: "medium" });
    expect(dataset.header).toBe("compact");
    expect(dataset.buttons).toBe("medium");
    expect(dataset.density).toBeUndefined();
    expect(dataset.text).toBeUndefined();

    applyDisplay({ theme: "system", header: "standard", density: "normal", textSize: "100", buttonSize: "auto" });
    expect(dataset.buttons).toBeUndefined();

    // Stored payload with an unknown buttonSize falls back to Auto.
    store.set("scratchpad:display", JSON.stringify({ theme: "oled", header: "standard", density: "compact", textSize: "90", buttonSize: "xl" }));
    expect(applyStoredDisplay()).toEqual({ theme: "oled", header: "standard", density: "compact", textSize: "90", buttonSize: "auto" });
    expect(dataset.buttons).toBeUndefined();
  });

  it("use the shared system fonts", () => {
    expect(DEFAULT_SETTINGS.fontFamily.startsWith('"Cascadia Code"')).toBe(true);
  });
});
