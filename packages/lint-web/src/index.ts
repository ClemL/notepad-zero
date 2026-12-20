export * from "./types";
export * from "./tsql";
export * from "./powershell";
export * from "./json";
export * from "./csv";
export * from "./env";
export * from "./markdown";
export * from "./yaml";

import type { WebLinter } from "./types";
import { createTsqlLinter } from "./tsql";
import { createPowerShellLinter } from "./powershell";
import { createJsonLinter } from "./json";
import { createCsvLinter } from "./csv";
import { createEnvLinter } from "./env";
import { createMarkdownLinter } from "./markdown";
import { createYamlLinter } from "./yaml";

/** All browser-side linters. The desktop build replaces sql/powershell with sidecar-backed ones and keeps the rest. */
export function createWebLinters(opts: { jsonAllowComments?: () => boolean } = {}): WebLinter[] {
  return [
    createTsqlLinter(),
    createPowerShellLinter(),
    createJsonLinter(opts.jsonAllowComments),
    createCsvLinter(),
    createEnvLinter(),
    createMarkdownLinter(),
    createYamlLinter(),
  ];
}
