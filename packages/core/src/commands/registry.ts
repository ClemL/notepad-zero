import type { Keybinding } from "../settings/settings";
import { eventKey, formatKeys, keyMatches, parseKey, type ParsedKey } from "./keys";

export type MenuId = "file" | "edit" | "search" | "view" | "encoding" | "language" | "tools" | "run" | "help";

export interface Command {
  id: string;
  title: string;
  category?: string;
  /** Default keybindings. */
  keys?: string[];
  /**
   * Keys the editor (Monaco) answers to itself, such as Ctrl+F for Find. Shown in menus, the palette and
   * Keyboard Shortcuts, never bound here, so Monaco keeps handling them.
   */
  hint?: string[];
  menu?: { id: MenuId; group?: number; order?: number };
  /** Hidden when it returns false (e.g. desktop-only commands on the web). */
  when?: () => boolean;
  /** Global handler runs even when focus is in a text input other than the editor. */
  global?: boolean;
  run: (arg?: unknown) => unknown | Promise<unknown>;
}

export class CommandRegistry {
  private readonly commands = new Map<string, Command>();
  private bindings: { key: ParsedKey; spec: string; command: string }[] = [];
  private listeners = new Set<() => void>();
  onError: (cmd: Command, err: unknown) => void = (_c, e) => console.error(e);

  register(cmds: Command[]): void {
    for (const c of cmds) this.commands.set(c.id, c);
    this.emit();
  }

  get(id: string): Command | undefined { return this.commands.get(id); }

  all(): Command[] {
    return [...this.commands.values()].filter((c) => !c.when || c.when());
  }

  async execute(id: string, arg?: unknown): Promise<void> {
    const c = this.commands.get(id);
    if (!c) { console.warn(`Unknown command ${id}`); return; }
    if (c.when && !c.when()) return;
    try { await c.run(arg); } catch (e) { this.onError(c, e); }
  }

  /** Rebuilds bindings: defaults, then user keybindings.json entries ("-command" removes a default). */
  applyKeybindings(user: Keybinding[]): void {
    const list: { spec: string; command: string }[] = [];
    for (const c of this.commands.values()) for (const k of c.keys ?? []) list.push({ spec: k, command: c.id });
    for (const b of user) {
      if (b.command.startsWith("-")) {
        const id = b.command.slice(1);
        for (let i = list.length - 1; i >= 0; i--) if (list[i].command === id && (!b.key || list[i].spec === b.key)) list.splice(i, 1);
      } else {
        // a user binding replaces any default on the same key
        for (let i = list.length - 1; i >= 0; i--) if (list[i].spec === b.key) list.splice(i, 1);
        list.push({ spec: b.key, command: b.command });
      }
    }
    this.bindings = list.map((b) => ({ key: parseKey(b.spec), spec: b.spec, command: b.command }));
    this.emit();
  }

  keysFor(id: string): string[] {
    return this.bindings.filter((b) => b.command === id).map((b) => b.spec);
  }

  /** The keys to show for a command: its bindings (after keybindings.json), else the editor's own keys. */
  shortcutsFor(id: string): string[] {
    const bound = this.keysFor(id);
    return bound.length ? bound : (this.commands.get(id)?.hint ?? []);
  }

  /**
   * A control's tooltip with its keys, as the owner's apps write them: "New tab (Ctrl+N or Alt+N)". Every key is
   * named, since the browser keeps some (Ctrl+N) for itself on the web.
   */
  withKey(label: string, id: string): string {
    const keys = this.shortcutsFor(id);
    return keys.length ? `${label} (${formatKeys(keys)})` : label;
  }

  /** Returns the command bound to the event, if any and enabled. */
  match(e: KeyboardEvent): Command | undefined {
    const ek = eventKey(e);
    for (let i = this.bindings.length - 1; i >= 0; i--) {
      const b = this.bindings[i];
      if (keyMatches(b.key, ek)) {
        const c = this.commands.get(b.command);
        if (c && (!c.when || c.when())) return c;
      }
    }
    return undefined;
  }

  subscribe(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private emit() { for (const l of this.listeners) l(); }
}
