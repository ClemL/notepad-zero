/** Keybinding parsing and matching ("ctrl+shift+p" style, VS Code compatible). */

export interface ParsedKey { ctrl: boolean; shift: boolean; alt: boolean; meta: boolean; key: string; }

const ALIASES: Record<string, string> = {
  esc: "escape", del: "delete", ins: "insert", return: "enter", plus: "=", pgup: "pageup", pgdn: "pagedown",
  up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright", space: " ",
};

export function parseKey(spec: string): ParsedKey {
  const parts = spec.toLowerCase().split("+").map((p) => p.trim()).filter((p, i, a) => p !== "" || i === a.length - 1);
  const k: ParsedKey = { ctrl: false, shift: false, alt: false, meta: false, key: "" };
  for (const p of parts) {
    if (p === "ctrl" || p === "control" || p === "cmdorctrl") k.ctrl = true;
    else if (p === "shift") k.shift = true;
    else if (p === "alt" || p === "option") k.alt = true;
    else if (p === "meta" || p === "cmd" || p === "win") k.meta = true;
    else k.key = ALIASES[p] ?? p;
  }
  return k;
}

/** Normalizes a KeyboardEvent to the same shape. Uses `code` for letters/digits so layouts and Shift do not change the key. */
export function eventKey(e: KeyboardEvent): ParsedKey {
  let key = e.key.toLowerCase();
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (e.code === "Equal") key = "=";
  else if (e.code === "Minus") key = "-";
  else if (e.code === "Backquote") key = "`";
  else if (e.code === "Slash") key = "/";
  return { ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey, key };
}

export function keyMatches(spec: ParsedKey, e: ParsedKey): boolean {
  return spec.key === e.key && spec.ctrl === e.ctrl && spec.shift === e.shift && spec.alt === e.alt && spec.meta === e.meta;
}

const KEY_NAMES: Record<string, string> = {
  arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right", pageup: "PageUp", pagedown: "PageDown",
  escape: "Esc", " ": "Space", space: "Space",
};

/** "ctrl+shift+p" → "Ctrl+Shift+P", "alt+arrowup" → "Alt+Up", "ctrl+=" → "Ctrl+=". */
export function formatKey(spec: string): string {
  // A trailing "+" is the plus key ("ctrl++"), not a separator.
  const parts = spec.endsWith("++") ? [...spec.slice(0, -2).split("+"), "+"] : spec.split("+");
  return parts
    .map((p) => KEY_NAMES[p.toLowerCase()] ?? (p.length <= 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
    .join("+");
}

/** Every key for one command, for Keyboard Shortcuts: "Ctrl+N or Alt+N", "Ctrl+Tab, Ctrl+PageDown or …". */
export function formatKeys(specs: readonly string[]): string {
  const shown = specs.map(formatKey);
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} or ${shown[shown.length - 1]}`;
}
