import { useEffect, useRef, useState } from "react";
import { useApp, useController } from "./hooks";
import { formatKeys } from "../commands/keys";
import { BUTTON_SIZES, DEFAULT_ARRANGEMENT, DEFAULT_BUTTON_SIZE, DEFAULT_DENSITY, DEFAULT_HEADER, DEFAULT_TEXT_SIZE, DEFAULT_THEME, DENSITIES, HEADERS, LAYOUTS, MARKDOWN_LAYOUTS, SMALL_LAYOUTS, TEXT_SIZES, THEMES } from "../settings/display";

function screenText(): string {
  const dpr = Math.round(window.devicePixelRatio * 100) / 100;
  return `${window.innerWidth} × ${window.innerHeight} CSS pixels at ${dpr}× (screen ${window.screen.width} × ${window.screen.height})`;
}

/** The gear at the menu bar's end, as every one of the owner's apps has in its header. */
export function DisplaySettingsButton() {
  const c = useController();
  return (
    <button
      className="sp-menu-btn sp-gear"
      aria-label="Display settings"
      aria-haspopup="dialog"
      title="Theme, layout, header, density, text size, button size, this screen and the keyboard shortcuts"
      onClick={() => c.store.setState({ displayOpen: true })}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
        <path
          d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm7.4-2.5a7.5 7.5 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.7-1l-.4-2.5h-4l-.4 2.5a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.5 7.5 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.6 7.6 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.6 7.6 0 0 0 1.7-1l2.4 1 2-3.4Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

export function DisplaySettingsDialog() {
  const open = useApp((s) => s.displayOpen);
  return open ? <DisplaySettingsView /> : null;
}

/**
 * Display settings, in the order the owner's other apps use: Theme, Layout, Header, Density, Text size, Button size, then
 * this app's own (Markdown files, Small screens), This screen, Keyboard shortcuts, Reset. A choice applies at once, is saved in settings.json, and leaves the dialog open.
 */
function DisplaySettingsView() {
  const c = useController();
  const settings = useApp((s) => s.settings);
  const [screen, setScreen] = useState(screenText);
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    first.current?.focus();
    const onResize = () => setScreen(screenText());
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      opener?.focus();
    };
  }, []);
  const close = () => c.store.setState({ displayOpen: false });
  const group = <T extends string>(label: string, items: readonly { id: T; label: string; tip?: string }[], current: T, choose: (id: T) => void, ref?: React.Ref<HTMLButtonElement>) => {
    const id = `sp-display-${label.toLowerCase().replace(/\W+/g, "-")}`;
    return (
      <div className="sp-display-group">
        <div className="sp-display-legend" id={id}>{label}</div>
        <div className="sp-seg" role="group" aria-labelledby={id}>
          {items.map((i, n) => (
            <button key={i.id} ref={n === 0 ? ref : undefined} className="sp-btn" aria-pressed={current === i.id} title={i.tip} onClick={() => choose(i.id)}>
              {i.label}
            </button>
          ))}
        </div>
      </div>
    );
  };
  const help = c.commands.shortcutsFor("help.shortcuts");
  return (
    <div
      className="sp-overlay sp-overlay-menu"
      onMouseDown={close}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}
    >
      <div className="sp-dialog sp-display" role="dialog" aria-modal="true" aria-labelledby="sp-display-t" onMouseDown={(e) => e.stopPropagation()}>
        <h2 id="sp-display-t">Display settings</h2>
        {group("Theme", THEMES, settings.theme, (theme) => c.updateSettings({ theme }), first)}
        {group("Layout", LAYOUTS, settings.layout, (layout) => c.updateSettings({ layout }))}
        {group("Header", HEADERS, settings.header, (header) => c.updateSettings({ header }))}
        {group("Density", DENSITIES, settings.density, (density) => c.updateSettings({ density }))}
        {group("Text size", TEXT_SIZES.map((t) => ({ id: t, label: `${t}%` })), settings.textSize, (textSize) => c.updateSettings({ textSize }))}
        {group("Button size", BUTTON_SIZES, settings.buttonSize, (buttonSize) => c.updateSettings({ buttonSize }))}
        {group("Markdown files", MARKDOWN_LAYOUTS, settings.markdownLayout, (markdownLayout) => c.updateSettings({ markdownLayout }))}
        {group("Small screens", SMALL_LAYOUTS, settings.smallLayout, (smallLayout) => c.updateSettings({ smallLayout }))}
        <div className="sp-display-group">
          <div className="sp-display-legend">This screen</div>
          <p className="muted small" data-testid="screen-size">{screen}</p>
        </div>
        <div className="sp-dialog-buttons">
          <button
            className="sp-btn"
            title={help.length ? `Every key, by section (${formatKeys(help)})` : "Every key, by section"}
            onClick={() => c.store.setState({ displayOpen: false, shortcutsOpen: true })}
          >
            Keyboard shortcuts…{help.length > 0 && <kbd>{formatKeys(help)}</kbd>}
          </button>
          <button className="sp-btn" onClick={() => c.updateSettings({ theme: DEFAULT_THEME, header: DEFAULT_HEADER, density: DEFAULT_DENSITY, textSize: DEFAULT_TEXT_SIZE, buttonSize: DEFAULT_BUTTON_SIZE, ...DEFAULT_ARRANGEMENT })}>
            Reset display settings
          </button>
          <button className="sp-btn primary" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}
