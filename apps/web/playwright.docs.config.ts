import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

// Retakes the images in docs/images from the production build: `pnpm build`, then `pnpm docs:images`.
// Kept apart from the browser tests (`pnpm e2e`), which never run it. CHROMIUM_PATH points at a browser
// outside Playwright's own store.
const executablePath = process.env.CHROMIUM_PATH;

export default defineConfig({
  ...base,
  testDir: "../../docs/capture",
  testMatch: /.*\.capture\.ts$/,
  timeout: 240_000,
  use: { ...base.use, ...(executablePath ? { launchOptions: { executablePath } } : {}) },
  projects: undefined,
  webServer: { ...base.webServer!, command: "pnpm exec vite preview --port 4173 --strictPort" },
});
