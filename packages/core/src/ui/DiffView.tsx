import { useEffect, useRef, useState } from "react";
import { textScale } from "../settings/display";
import { useApp, useController } from "./hooks";
import type { Tab } from "../session/store";

/** Compare two tabs with Monaco's diff editor (spec §4.7). Both sides stay editable and in sync with their tabs. */
export function DiffView({ tab }: { tab: Tab }) {
  const c = useController();
  const el = useRef<HTMLDivElement>(null);
  const settings = useApp((s) => s.settings);
  const [inline, setInline] = useState(false);
  const [ignoreWs, setIgnoreWs] = useState(false);
  const [changes, setChanges] = useState(0);
  const left = useApp((s) => s.tabs.find((t) => t.id === tab.diff?.left));
  const right = useApp((s) => s.tabs.find((t) => t.id === tab.diff?.right));
  useEffect(() => {
    if (!el.current || !tab.diff) return;
    const original = c.models.get(tab.diff.left);
    const modified = c.models.get(tab.diff.right);
    if (!original || !modified) return;
    const ed = c.monaco.editor.createDiffEditor(el.current, {
      automaticLayout: true,
      originalEditable: true,
      renderSideBySide: !inline,
      ignoreTrimWhitespace: ignoreWs,
      fontFamily: settings.fontFamily,
      fontSize: Math.round(settings.fontSize * textScale(settings.textSize)),
      minimap: { enabled: false },
      renderOverviewRuler: true,
    });
    ed.setModel({ original, modified });
    const sub = ed.onDidUpdateDiff(() => setChanges(ed.getLineChanges()?.length ?? 0));
    return () => { sub.dispose(); ed.setModel(null); ed.dispose(); };
  }, [c, tab.diff, inline, ignoreWs, settings.fontFamily, settings.fontSize, settings.textSize]);
  return (
    <div className="sp-diff">
      <div className="sp-toolbar">
        <span><strong>{left?.title}</strong> ↔ <strong>{right?.title}</strong></span>
        <span className="muted">{changes} change(s)</span>
        <label className="sp-check"><input type="checkbox" checked={inline} onChange={(e) => setInline(e.target.checked)} /> Inline</label>
        <label className="sp-check"><input type="checkbox" checked={ignoreWs} onChange={(e) => setIgnoreWs(e.target.checked)} /> Ignore trailing whitespace</label>
      </div>
      <div className="sp-diff-host" ref={el} />
    </div>
  );
}
