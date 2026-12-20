import { createContext, useContext, useSyncExternalStore, useRef } from "react";
import type { EditorController } from "../editor/controller";
import type { AppState } from "../session/store";

export const ControllerContext = createContext<EditorController | null>(null);

export function useController(): EditorController {
  const c = useContext(ControllerContext);
  if (!c) throw new Error("ControllerContext missing");
  return c;
}

/** Subscribes to a slice of app state. Uses shallow equality for arrays/objects returned by the selector. */
export function useApp<T>(selector: (s: AppState) => T): T {
  const c = useController();
  const last = useRef<{ v: T } | null>(null);
  const get = () => {
    const v = selector(c.store.getState());
    if (last.current && shallowEqual(last.current.v, v)) return last.current.v;
    last.current = { v };
    return v;
  };
  return useSyncExternalStore(c.store.subscribe, get, get);
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  return true;
}

export function useCommandsVersion(): number {
  const c = useController();
  const ver = useRef(0);
  return useSyncExternalStore((cb) => c.commands.subscribe(() => { ver.current++; cb(); }), () => ver.current);
}
