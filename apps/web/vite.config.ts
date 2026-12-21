import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

const EDITOR_EXTS = [".sql", ".ps1", ".psm1", ".psd1", ".json", ".jsonl", ".csv", ".tsv", ".md", ".env", ".txt", ".log", ".yml", ".yaml", ".xml", ".edi"];

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "autoUpdate",
      injectRegister: false,
      includeAssets: ["icon.svg", "icon-192.png", "icon-512.png"],
      workbox: {
        // Monaco and Mermaid chunks are large; precache them so the editor works offline.
        maximumFileSizeToCacheInBytes: 12 * 1024 * 1024,
        globPatterns: ["**/*.{js,css,html,svg,png,ttf,woff2}"],
        navigateFallback: "/index.html",
      },
      manifest: {
        name: "Scratchpad",
        short_name: "Scratchpad",
        description: "Notepad++-style editor: tabs, find/replace, Markdown/JSON/CSV viewers, T-SQL and PowerShell linting.",
        theme_color: "#1e1e1e",
        background_color: "#1e1e1e",
        display: "standalone",
        start_url: "/",
        scope: "/",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
        // PWA file handling (Chromium): "Open with Scratchpad" from Explorer (spec §4.1).
        file_handlers: [
          {
            action: "/",
            accept: { "text/plain": EDITOR_EXTS as unknown as `.${string}`[] },
          },
        ],
      } as Record<string, unknown>,
    }),
  ],
  worker: { format: "es" },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 6000,
    sourcemap: false,
  },
  server: { port: 5173 },
  preview: { port: 4173 },
});
