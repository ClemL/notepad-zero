import { createRoot } from "react-dom/client";
import { applyStoredDisplay } from "./settings/display";
import { createElement } from "react";
import "./palette.css";
import "./looks.css";
import "./chrome.css";
import "./styles.css";
import { setupMonaco } from "./editor/monacoSetup";
import { EditorController } from "./editor/controller";
import { builtinCommands } from "./commands/builtin";
import { ScratchpadApp } from "./ui/App";
import type { Platform } from "./providers";

export * from "./providers";
export * from "./text/encoding";
export * from "./text/lineOps";
export * from "./text/caseOps";
export * from "./text/transforms";
export * from "./text/language";
export * from "./text/tail";
export { CsvDocument, applyLineOps, scanRecords, type LineOp as CsvLineOp } from "./grid/csvEdit";
export * from "./search/replaceEngine";
export * from "./settings/settings";
export * from "./env/pathTools";
export { GenericSearchProvider } from "./search/genericSearch";
export { EditorController } from "./editor/controller";
export type { Command } from "./commands/registry";

/** Boots the shared UI into `el` with the host's providers. Returns the controller (for tests and host hooks). */
export async function mountScratchpad(el: HTMLElement, platform: Platform, extraCommands: (c: EditorController) => import("./commands/registry").Command[] = () => []): Promise<EditorController> {
  // The display settings kept from last time, before anything renders (settings.json loads later).
  applyStoredDisplay();
  const monaco = setupMonaco();
  const controller = new EditorController(platform, monaco);
  controller.commands.register(builtinCommands(controller));
  controller.commands.register(extraCommands(controller));
  const root = createRoot(el);
  root.render(createElement(ScratchpadApp, { controller }));
  await controller.init();
  (window as unknown as { __scratchpad?: EditorController }).__scratchpad = controller;
  return controller;
}
