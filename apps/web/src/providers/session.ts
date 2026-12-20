import { createStore, get, set } from "idb-keyval";
import type { SessionState, SessionStore } from "@scratchpad/core";
import type { FsaFileSystemProvider } from "./fsa";

const db = createStore("scratchpad", "kv");

/** Session restore in IndexedDB (spec §4.1): tabs, unsaved buffers, recent files; handles persisted alongside. */
export class IndexedDbSessionStore implements SessionStore {
  constructor(private readonly fsa?: FsaFileSystemProvider) {}

  async save(state: SessionState): Promise<void> {
    if (this.fsa) {
      const ids = new Set<string>();
      for (const t of state.tabs) if (t.fileRef) ids.add(t.fileRef.id);
      for (const r of state.recent) ids.add(r.ref.id);
      await Promise.all([...ids].map((id) => this.fsa!.persist(id)));
      // Occasionally prune orphaned handles.
      if (Math.random() < 0.05) await this.fsa.prune(ids);
    }
    await set("session", state, db);
  }

  async load(): Promise<SessionState | null> {
    return (await get<SessionState>("session", db)) ?? null;
  }
}

export const webSettingsStore = {
  load: () => get<unknown>("settings", db).then((v) => v ?? null),
  save: (v: unknown) => set("settings", v, db),
};
