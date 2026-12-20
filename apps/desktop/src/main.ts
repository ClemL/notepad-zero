import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { mountScratchpad, type EditorController } from "@scratchpad/core";
import { createDesktopPlatform } from "./platform";

let controller: EditorController | undefined;
const platform = createDesktopPlatform({ workspaceRoot: () => controller?.state.folderRoot?.path });

controller = await mountScratchpad(document.getElementById("root")!, platform);

// Window close: write the session (including unsaved buffers) first, then exit (Rust closes anyway after 5 s).
void listen("close-requested", async () => {
  try {
    await controller?.saveSession();
  } finally {
    await invoke("app_exit");
  }
});
