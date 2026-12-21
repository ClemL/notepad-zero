import { useEffect, useRef, useState } from "react";
import { useApp } from "./hooks";
import type { DialogRequest } from "../session/store";

export function Dialogs() {
  const dialogs = useApp((s) => s.dialogs);
  const top = dialogs[dialogs.length - 1];
  if (!top) return null;
  return <DialogView key={top.id} d={top} />;
}

function DialogView({ d }: { d: DialogRequest }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((d.fields ?? []).map((f) => [f.name, f.value])));
  const first = useRef<HTMLElement | null>(null);
  useEffect(() => { setTimeout(() => first.current?.focus(), 0); }, []);
  const cancelId = d.buttons.find((b) => b.id === "cancel")?.id ?? d.buttons[d.buttons.length - 1]?.id ?? "cancel";
  const primary = d.buttons.find((b) => b.primary) ?? d.buttons[0];
  const missing = (d.fields ?? []).some((f) => f.required && f.type === "text" && !values[f.name]?.trim());
  return (
    <div className="sp-overlay" onKeyDown={(e) => { if (e.key === "Escape") d.resolve({ button: cancelId, values }); }}>
      <div className="sp-dialog" role="alertdialog" aria-modal="true" aria-labelledby={`${d.id}-t`}>
        <h2 id={`${d.id}-t`}>{d.title}</h2>
        <p className="sp-dialog-msg">{d.message}</p>
        {d.detail && <pre className="sp-dialog-detail">{d.detail}</pre>}
        {d.fields && (
          <form
            className="sp-dialog-form"
            onSubmit={(e) => { e.preventDefault(); if (!missing) d.resolve({ button: primary.id, values }); }}
          >
            {d.fields.map((f, i) => (
              <label key={f.name} className={f.type === "checkbox" ? "check" : ""}>
                {f.type === "checkbox" ? (
                  <>
                    <input type="checkbox" checked={values[f.name] === "true"} onChange={(e) => setValues({ ...values, [f.name]: String(e.target.checked) })} ref={i === 0 ? (el) => { first.current = el; } : undefined} />
                    <span>{f.label}</span>
                  </>
                ) : (
                  <>
                    <span>{f.label}</span>
                    <input className="sp-input" value={values[f.name] ?? ""} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} ref={i === 0 ? (el) => { first.current = el; } : undefined} />
                  </>
                )}
              </label>
            ))}
            <button type="submit" hidden />
          </form>
        )}
        <div className="sp-dialog-buttons">
          {d.buttons.map((b, i) => (
            <button
              key={b.id}
              className={b.primary ? "sp-btn primary" : "sp-btn"}
              disabled={b.primary && missing}
              ref={!d.fields && (b.primary || (i === 0 && !d.buttons.some((x) => x.primary))) ? (el) => { first.current = el; } : undefined}
              onClick={() => d.resolve({ button: b.id, values })}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="sp-toasts" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={`sp-toast ${t.kind}`}>{t.text}</div>)}
    </div>
  );
}
