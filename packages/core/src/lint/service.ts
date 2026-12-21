import type * as Monaco from "monaco-editor";
import type { Diagnostic, Linter, Severity } from "../providers";
import type { EditorController } from "../editor/controller";
import type { RuleLevel } from "../settings/settings";

export function applyRuleConfig(diags: Diagnostic[], rules: Record<string, RuleLevel>): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const d of diags) {
    const level = rules[d.ruleId];
    if (level === "off") continue;
    out.push(level ? { ...d, severity: level as Severity } : d);
  }
  return out;
}

export function toMarkerSeverity(monaco: typeof Monaco, s: Severity): Monaco.MarkerSeverity {
  return s === "error" ? monaco.MarkerSeverity.Error : s === "warning" ? monaco.MarkerSeverity.Warning : s === "info" ? monaco.MarkerSeverity.Info : monaco.MarkerSeverity.Hint;
}

/** Runs linters on open, on save and debounced on change (spec §4.3), and maps results to Monaco markers + Problems. */
export class LintService {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly owners = new Map<string, Set<string>>();

  constructor(private readonly c: EditorController) {}

  lintersFor(language: string): Linter[] {
    return this.c.platform.linters.filter((l) => l.languages.includes(language));
  }

  schedule(tabId: string, delay?: number): void {
    const prev = this.timers.get(tabId);
    if (prev) clearTimeout(prev);
    this.timers.set(tabId, setTimeout(() => { this.timers.delete(tabId); void this.run(tabId); }, delay ?? this.c.settings.lint.debounceMs));
  }

  async run(tabId: string): Promise<void> {
    const monaco = this.c.monaco;
    const tab = this.c.getTab(tabId);
    const model = this.c.models.get(tabId);
    if (!tab || !model || model.isDisposed()) return;
    const settings = this.c.settings;
    const linters = settings.lint.enabled ? this.lintersFor(tab.language) : [];
    if (linters.length === 0) { this.clear(tabId); return; }
    const version = model.getVersionId();
    const text = model.getValue(monaco.editor.EndOfLinePreference.LF);
    const uri = tab.fileRef?.path ?? tab.fileRef?.name ?? tab.title;
    const results = await Promise.allSettled(linters.map((l) => l.lint(text, uri)));
    if (model.isDisposed() || model.getVersionId() !== version) return;
    const all: Diagnostic[] = [];
    const owners = this.owners.get(tabId) ?? new Set<string>();
    results.forEach((r, i) => {
      const l = linters[i];
      const diags = r.status === "fulfilled" ? applyRuleConfig(r.value, settings.lint.rules) : [];
      if (r.status === "rejected") console.warn(`Linter ${l.id} failed`, r.reason);
      owners.add(l.id);
      monaco.editor.setModelMarkers(model, l.id, diags.map((d) => ({
        startLineNumber: d.line,
        startColumn: d.col,
        endLineNumber: d.endLine,
        endColumn: Math.max(d.endCol, d.endLine === d.line ? d.col + 1 : d.endCol),
        severity: toMarkerSeverity(monaco, d.severity),
        message: d.message,
        code: d.ruleId,
        source: d.source ?? l.id,
      })));
      all.push(...diags.map((d) => ({ ...d, source: d.source ?? l.id })));
    });
    this.owners.set(tabId, owners);
    const rank: Record<Severity, number> = { error: 0, warning: 1, info: 2, hint: 3 };
    all.sort((a, b) => a.line - b.line || a.col - b.col || rank[a.severity] - rank[b.severity]);
    this.c.store.setState((s) => ({ diagnostics: { ...s.diagnostics, [tabId]: all } }));
  }

  clear(tabId: string): void {
    const model = this.c.models.get(tabId);
    const owners = this.owners.get(tabId);
    if (model && !model.isDisposed() && owners) for (const o of owners) this.c.monaco.editor.setModelMarkers(model, o, []);
    this.owners.delete(tabId);
    const t = this.timers.get(tabId);
    if (t) clearTimeout(t);
    this.timers.delete(tabId);
    this.c.store.setState((s) => {
      if (!(tabId in s.diagnostics)) return {};
      const d = { ...s.diagnostics };
      delete d[tabId];
      return { diagnostics: d };
    });
  }

  relintAll(): void {
    for (const id of this.c.models.keys()) this.schedule(id, 10);
  }
}
