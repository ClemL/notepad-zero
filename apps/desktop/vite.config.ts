import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and serves ../dist in release builds.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  worker: { format: "es" },
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    // WebView2 (Evergreen) on Windows is current Chromium.
    target: "es2022",
    chunkSizeWarningLimit: 6000,
    sourcemap: false,
  },
});
