import { useCallback, useEffect, useRef } from "react";

/**
 * Back closes what is open: on Android the back gesture with a menu or dialog open should close it,
 * not leave the page (or, in the installed app, close the app). While `open`, the overlay holds a
 * history entry of its own at the same address; Back pops it, which closes the overlay. Closed any
 * other way (Esc, a press outside, its button), the overlay gives its entry back, so history is as
 * it was. The entry copies the router's own state (Next keeps its tree there; replacing it wholesale
 * makes Next reload the page) and adds one key.
 *
 * Something chosen inside the overlay that changes the address reuses the entry rather than leaving
 * it behind as a dead Back press: call the returned `release()` first, and when it returns true,
 * write the new address with replaceState.
 */
const KEY = "__overlay";

type HistoryState = Record<string, unknown> | null;
const current = () => (window.history.state as HistoryState)?.[KEY];

/**
 * A Back this module started that has not landed yet. `history.back()` is asynchronous, so an
 * overlay reopened at once (Esc, then Space) would push its entry before that Back arrived, and the
 * late popstate would close it again. A new overlay waits for it instead.
 */
let settling: Promise<void> | null = null;

function goBack(landed: () => void): void {
  settling = new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener("popstate", done);
      window.clearTimeout(timer);
      landed();
      settling = null;
      resolve();
    };
    // A Back that never fires (no entry to return to) must not hold overlays for ever.
    const timer = window.setTimeout(done, 1000);
    window.addEventListener("popstate", done);
    window.history.back();
  });
}

/**
 * Runs `fn` now, or once a Back started by a closing overlay has landed: a view or address pushed
 * before that Back arrives would be popped by it.
 */
export function afterBack(fn: () => void): void {
  if (settling) void settling.then(fn);
  else fn();
}

/** Resolves once a Back this module started has landed (at once when none is pending). */
export function whenSettled(): Promise<void> {
  return settling ?? Promise.resolve();
}

export function useBackToClose(open: boolean, onClose: () => void): () => boolean {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const entry = useRef<string | null>(null);
  const restore = useRef<ScrollRestoration>("auto");

  useEffect(() => {
    if (!open) return;
    const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    let active = true;
    let listening = false;
    let mode: ScrollRestoration = "auto";
    const onPop = () => {
      if (current() === token) return;
      window.history.scrollRestoration = mode;
      entry.current = null;
      closeRef.current();
    };
    const hold = () => {
      if (!active) return;
      // Back would scroll the page to where it was when the overlay opened, undoing whatever the
      // overlay scrolled to: the browser restores the position of the entry it returns to unless
      // that entry says manual. So the entry below says manual while the overlay holds one above
      // it, and gets its own mode back once Back lands.
      mode = window.history.scrollRestoration;
      window.history.scrollRestoration = "manual";
      restore.current = mode;
      window.history.pushState({ ...((window.history.state as HistoryState) ?? {}), [KEY]: token }, "");
      entry.current = token;
      window.addEventListener("popstate", onPop);
      listening = true;
    };
    if (settling) void settling.then(hold);
    else hold();
    return () => {
      active = false;
      if (listening) window.removeEventListener("popstate", onPop);
      if (entry.current === token && current() === token) goBack(() => (window.history.scrollRestoration = mode));
      entry.current = null;
    };
  }, [open]);

  return useCallback(() => {
    const held = entry.current !== null && current() === entry.current;
    // The reused entry gets the mode back for whatever is pushed after it; the one below keeps
    // manual, so Back from the new address leaves the page where it is.
    if (held) window.history.scrollRestoration = restore.current;
    entry.current = null;
    return held;
  }, []);
}
