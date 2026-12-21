import { useCallback, useEffect, useMemo, useState } from "react";
import { isSecretName } from "@scratchpad/lint-web";
import { useController } from "./hooks";
import type { EnvBackup, EnvScope, EnvVar } from "../providers";
import { analyzePath, joinPath, requiredKind, splitPath } from "../env/pathTools";

type Pending = Map<string, EnvVar | null>; // name -> new value, or null = delete

/** Windows environment variable editor (spec §4.6): User + Machine side by side, PATH editor, backups. */
export function EnvEditor() {
  const c = useController();
  const env = c.platform.env!;
  const [vars, setVars] = useState<Record<EnvScope, EnvVar[]>>({ User: [], Machine: [] });
  const [pending, setPending] = useState<Record<EnvScope, Pending>>({ User: new Map(), Machine: new Map() });
  const [error, setError] = useState<string | null>(null);
  const [pathEdit, setPathEdit] = useState<EnvScope | null>(null);
  const [backups, setBackups] = useState<EnvBackup[]>([]);
  const [reveal, setReveal] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    try {
      const [u, m] = await Promise.all([env.list("User"), env.list("Machine")]);
      setVars({ User: u.sort(byName), Machine: m.sort(byName) });
      setPending({ User: new Map(), Machine: new Map() });
      setBackups((await env.listBackups?.()) ?? []);
      setError(null);
    } catch (e) { setError((e as Error).message); }
  }, [env]);
  useEffect(() => { void load(); }, [load]);

  // Expand preview for %VAR% values (P1).
  useEffect(() => {
    if (!env.expand) return;
    let cancelled = false;
    void (async () => {
      const out: Record<string, string> = {};
      for (const scope of ["User", "Machine"] as EnvScope[]) for (const v of effective(vars[scope], pending[scope])) {
        if (/%[^%\s]+%/.test(v.value)) out[`${scope}:${v.name}`] = await env.expand!(v.value);
      }
      if (!cancelled) setExpanded(out);
    })();
    return () => { cancelled = true; };
  }, [env, vars, pending]);

  const change = (scope: EnvScope, name: string, v: EnvVar | null) => setPending((p) => { const n = new Map(p[scope]); n.set(name, v); return { ...p, [scope]: n }; });

  const apply = async (scope: EnvScope) => {
    const p = pending[scope];
    if (p.size === 0) return;
    const set = [...p.values()].filter((v): v is EnvVar => v !== null);
    const remove = [...p.entries()].filter(([, v]) => v === null).map(([k]) => k);
    const summary = [...set.map((v) => `set ${v.name} (${v.kind})`), ...remove.map((r) => `delete ${r}`)].join("\n");
    const r = await c.confirm(`Apply ${scope} changes`, `A backup is written first.${scope === "Machine" ? " Machine changes need administrator approval (UAC prompt)." : ""}\n\n${summary}`, [{ id: "ok", label: "Apply", primary: true }, { id: "cancel", label: "Cancel" }]);
    if (r !== "ok") return;
    try {
      if (env.apply) await env.apply(scope, { set, remove });
      else { for (const v of set) await env.set(scope, v); for (const n of remove) await env.remove(scope, n); }
      c.toast(`${scope} environment updated and broadcast. Terminals and apps that are already running keep the old values until restarted.`, "success");
      await load();
    } catch (e) { c.toast(`Could not apply ${scope} changes: ${(e as Error).message}`, "error"); }
  };

  const restore = async (b: EnvBackup) => {
    if ((await c.confirm("Restore backup", `Restore the User and Machine variables from ${b.createdAt}? Machine values need administrator approval.`)) !== "ok") return;
    try { await env.restoreBackup!(b.id); c.toast("Backup restored.", "success"); await load(); }
    catch (e) { c.toast((e as Error).message, "error"); }
  };

  return (
    <div className="sp-env">
      <div className="sp-toolbar">
        <strong>Environment variables</strong>
        <input className="sp-input small" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="sp-btn small" onClick={() => void load()}>Reload</button>
        <span className="muted">Changes apply to new processes only. Values are never logged.</span>
      </div>
      {error && <div className="sp-error">{error}</div>}
      <div className="sp-env-cols">
        {(["User", "Machine"] as EnvScope[]).map((scope) => (
          <section key={scope} className="sp-env-col">
            <header className="sp-row space">
              <h3>{scope} {scope === "Machine" && <span className="muted small">(admin)</span>}</h3>
              <span className="sp-row tight">
                <button className="sp-btn small" onClick={() => setPathEdit(scope)}>Edit PATH…</button>
                <button className="sp-btn small" onClick={async () => {
                  const r = await c.dialog({ title: `New ${scope} variable`, message: "", fields: [{ name: "name", label: "Name", value: "", type: "text", required: true }, { name: "value", label: "Value", value: "", type: "text" }, { name: "expand", label: "Expandable (REG_EXPAND_SZ)", value: "false", type: "checkbox" }], buttons: [{ id: "ok", label: "Add", primary: true }, { id: "cancel", label: "Cancel" }] });
                  if (r.button === "ok") change(scope, r.values.name.trim(), { name: r.values.name.trim(), value: r.values.value, kind: requiredKind(r.values.value, r.values.expand === "true" ? "REG_EXPAND_SZ" : "REG_SZ") });
                }}>Add</button>
                <button className="sp-btn small primary" disabled={pending[scope].size === 0} onClick={() => void apply(scope)}>Apply ({pending[scope].size})</button>
              </span>
            </header>
            <table className="sp-table env">
              <thead><tr><th>Name</th><th>Value</th><th>Type</th><th /></tr></thead>
              <tbody>
                {effective(vars[scope], pending[scope]).filter((v) => !filter || v.name.toLowerCase().includes(filter.toLowerCase())).map((v) => {
                  const key = `${scope}:${v.name}`;
                  const secret = isSecretName(v.name);
                  const shown = !secret || reveal.has(key);
                  const changed = pending[scope].has(v.name);
                  return (
                    <tr key={v.name} className={changed ? "changed" : ""}>
                      <td className="mono">{v.name}</td>
                      <td className="mono value">
                        {shown ? (
                          <input
                            className="sp-input cell"
                            value={v.value}
                            onChange={(e) => change(scope, v.name, { ...v, value: e.target.value, kind: requiredKind(e.target.value, v.kind) })}
                            spellCheck={false}
                          />
                        ) : <span>••••••••</span>}
                        {secret && <button className="sp-link-btn" onClick={() => setReveal((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; })}>{shown ? "hide" : "reveal"}</button>}
                        {shown && expanded[key] && expanded[key] !== v.value && <div className="muted small expanded" title="Expanded value">→ {expanded[key]}</div>}
                      </td>
                      <td>
                        <select className="sp-select small" value={v.kind} onChange={(e) => change(scope, v.name, { ...v, kind: e.target.value as EnvVar["kind"] })} title="REG_EXPAND_SZ keeps %VAR% references working">
                          <option value="REG_SZ">REG_SZ</option>
                          <option value="REG_EXPAND_SZ">REG_EXPAND_SZ</option>
                        </select>
                      </td>
                      <td>
                        {/^path$/i.test(v.name) ? <button className="sp-link-btn" onClick={() => setPathEdit(scope)}>edit</button> : null}
                        <button className="sp-icon-btn" title={`Delete ${v.name}`} onClick={() => change(scope, v.name, null)}>🗑</button>
                      </td>
                    </tr>
                  );
                })}
                {[...pending[scope].entries()].filter(([, v]) => v === null).map(([name]) => (
                  <tr key={`del-${name}`} className="deleted"><td className="mono">{name}</td><td colSpan={2} className="muted">will be deleted</td><td><button className="sp-link-btn" onClick={() => setPending((p) => { const n = new Map(p[scope]); n.delete(name); return { ...p, [scope]: n }; })}>undo</button></td></tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
      </div>
      {env.listBackups && (
        <details className="sp-env-backups">
          <summary>Backups ({backups.length})</summary>
          <ul className="sp-list">
            {backups.map((b) => <li key={b.id}><span className="mono">{b.createdAt}</span><span className="muted small">{b.path}</span><button className="sp-btn small" onClick={() => void restore(b)}>Restore</button></li>)}
            {backups.length === 0 && <li className="muted">A JSON backup is written before every change.</li>}
          </ul>
        </details>
      )}
      {pathEdit && (
        <PathEditor
          scope={pathEdit}
          current={effective(vars[pathEdit], pending[pathEdit]).find((v) => /^path$/i.test(v.name))}
          other={effective(vars[pathEdit === "User" ? "Machine" : "User"], pending[pathEdit === "User" ? "Machine" : "User"]).find((v) => /^path$/i.test(v.name))?.value ?? ""}
          onClose={() => setPathEdit(null)}
          onSave={(v) => { change(pathEdit, v.name, v); setPathEdit(null); }}
        />
      )}
    </div>
  );
}

function PathEditor({ scope, current, other, onClose, onSave }: { scope: EnvScope; current?: EnvVar; other: string; onClose: () => void; onSave: (v: EnvVar) => void }) {
  const c = useController();
  const env = c.platform.env!;
  const [entries, setEntries] = useState<string[]>(() => splitPath(current?.value ?? ""));
  const [sel, setSel] = useState<number | null>(null);
  const [exists, setExists] = useState<boolean[] | null>(null);
  const info = useMemo(() => analyzePath(entries, splitPath(other)), [entries, other]);
  useEffect(() => {
    if (!env.pathExists) return;
    let cancelled = false;
    void (async () => {
      const expanded = env.expand ? await Promise.all(entries.map((e) => env.expand!(e))) : entries;
      const r = await env.pathExists!(expanded);
      if (!cancelled) setExists(r);
    })();
    return () => { cancelled = true; };
  }, [env, entries]);
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= entries.length) return;
    const n = [...entries];
    [n[i], n[j]] = [n[j], n[i]];
    setEntries(n);
    setSel(j);
  };
  const value = joinPath(entries);
  const kind = current?.kind === "REG_SZ" && !/%[^%\s]+%/.test(value) ? "REG_SZ" : "REG_EXPAND_SZ";
  return (
    <div className="sp-overlay">
      <div className="sp-dialog wide" role="dialog" aria-label={`${scope} PATH`}>
        <h2>{scope} PATH</h2>
        <p className="sp-dialog-msg">Saved as {kind}. Entries that do not exist on disk or that repeat are flagged. {value.length.toLocaleString()} characters.</p>
        <div className="sp-path-editor">
          <ol className="sp-list">
            {entries.map((e, i) => (
              <li key={i} className={sel === i ? "sel" : ""} onClick={() => setSel(i)}>
                <input className="sp-input cell mono" value={e} onChange={(ev) => setEntries(entries.map((x, k) => (k === i ? ev.target.value : x)))} />
                {exists && exists[i] === false && <span className="flag warn" title="Folder not found">missing</span>}
                {info[i]?.duplicateWithin && <span className="flag warn">duplicate</span>}
                {info[i]?.duplicateInOther && <span className="flag info" title={`Also in ${scope === "User" ? "Machine" : "User"} PATH`}>also in {scope === "User" ? "Machine" : "User"}</span>}
              </li>
            ))}
          </ol>
          <div className="sp-path-buttons">
            <button className="sp-btn small" onClick={() => { setEntries([...entries, ""]); setSel(entries.length); }}>Add</button>
            <button className="sp-btn small" disabled={sel === null} onClick={() => { if (sel !== null) { setEntries(entries.filter((_, k) => k !== sel)); setSel(null); } }}>Remove</button>
            <button className="sp-btn small" disabled={sel === null || sel === 0} onClick={() => sel !== null && move(sel, -1)}>Move up</button>
            <button className="sp-btn small" disabled={sel === null || sel === entries.length - 1} onClick={() => sel !== null && move(sel, 1)}>Move down</button>
            <button className="sp-btn small" onClick={() => { const seen = new Set<string>(); setEntries(entries.filter((e) => { const k = e.trim().replace(/[\\/]+$/, "").toLowerCase(); if (!k || seen.has(k)) return false; seen.add(k); return true; })); }}>Remove duplicates</button>
          </div>
        </div>
        <div className="sp-dialog-buttons">
          <button className="sp-btn primary" onClick={() => onSave({ name: current?.name ?? "Path", value, kind })}>OK (stage change)</button>
          <button className="sp-btn" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  );
}

function byName(a: EnvVar, b: EnvVar) { return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }); }

function effective(base: EnvVar[], p: Pending): EnvVar[] {
  const out = base.filter((v) => p.get(v.name) !== null).map((v) => p.get(v.name) ?? v);
  for (const [name, v] of p) if (v && !base.some((b) => b.name === name)) out.push(v);
  return out.sort(byName);
}
