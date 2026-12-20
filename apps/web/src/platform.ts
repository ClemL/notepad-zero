import { GenericSearchProvider, type Platform } from "@scratchpad/core";
import { createWebLinters } from "@scratchpad/lint-web";
import { FsaFileSystemProvider, InputFileSystemProvider, hasFileSystemAccess } from "./providers/fsa";
import { IndexedDbSessionStore, webSettingsStore } from "./providers/session";

/**
 * Web host: File System Access API on Chromium, <input>/download elsewhere; IndexedDB for session
 * and settings; browser-side linting only (spec §6.6: nothing leaves the browser). No runner, no
 * environment-variable store, no SQL.
 */
export function createWebPlatform(): Platform {
  const fsa = hasFileSystemAccess() ? new FsaFileSystemProvider() : null;
  const fs = fsa ?? new InputFileSystemProvider();
  let jsonComments = false;
  const platform: Platform = {
    name: "web",
    fs,
    session: new IndexedDbSessionStore(fsa ?? undefined),
    search: fsa ? new GenericSearchProvider(fs) : undefined,
    linters: createWebLinters({ jsonAllowComments: () => jsonComments }),
    settings: {
      load: async () => {
        const v = (await webSettingsStore.load()) as { jsonAllowComments?: boolean } | null;
        jsonComments = !!v?.jsonAllowComments;
        return v;
      },
      save: async (v) => { jsonComments = !!(v as { jsonAllowComments?: boolean }).jsonAllowComments; await webSettingsStore.save(v); },
    },
  };
  return platform;
}
