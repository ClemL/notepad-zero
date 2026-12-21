import { mountScratchpad } from "@scratchpad/core";
import { createWebPlatform } from "./platform";

void mountScratchpad(document.getElementById("root")!, createWebPlatform());

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  void import("virtual:pwa-register").then(({ registerSW }) => registerSW({ immediate: true }));
}
