import type * as Monaco from "monaco-editor";
import type { EditorController } from "./controller";

type Step = { type: "type"; text: string } | { type: "paste"; text: string } | { type: "command"; id: string; args?: unknown };

/** Commands that are not meaningful to replay (UI, clipboard reads, macro control itself). */
const IGNORED = /^(editor\.action\.(clipboard|quickCommand|showContextMenu|find|startFindReplaceAction|nextMatchFindAction|previousMatchFindAction)|workbench\.|scratchpad\.macro|type$|paste$|compositionStart|compositionEnd|replacePreviousChar)/;

/**
 * Macro record/playback (spec §4.7, P1). Records typed text, pastes and editor commands
 * (cursor moves, deletes, line operations) and replays them on the focused editor.
 * Uses Monaco's command service event, which is not part of the public API; if a Monaco
 * update removes it, recording degrades to typed text and pastes only.
 */
export class MacroRecorder {
  private steps: Step[] = [];
  private subs: Monaco.IDisposable[] = [];
  private recording = false;

  constructor(private readonly c: EditorController) {}

  get isRecording(): boolean { return this.recording; }

  start(): void {
    const ed = this.c.activeEditor;
    if (!ed) return;
    this.steps = [];
    this.recording = true;
    // onDidType exists on the editor instance but is not in the public typings.
    const onDidType = (ed as unknown as { onDidType?: (cb: (text: string) => void) => Monaco.IDisposable }).onDidType;
    if (onDidType) this.subs.push(onDidType.call(ed, (text: string) => this.push({ type: "type", text })));
    this.subs.push(ed.onDidPaste((e) => {
      const model = ed.getModel();
      if (model) this.push({ type: "paste", text: model.getValueInRange(e.range) });
    }));
    const svc = (ed as unknown as { _commandService?: { onWillExecuteCommand?: (cb: (e: { commandId: string; args: unknown[] }) => void) => Monaco.IDisposable } })._commandService;
    const sub = svc?.onWillExecuteCommand?.((e) => {
      if (!IGNORED.test(e.commandId)) this.push({ type: "command", id: e.commandId, args: e.args?.[0] });
    });
    if (sub) this.subs.push(sub);
    this.c.store.setState((s) => ({ macro: { ...s.macro, recording: true } }));
  }

  private push(step: Step): void {
    const last = this.steps[this.steps.length - 1];
    if (step.type === "type" && last?.type === "type") last.text += step.text;
    else this.steps.push(step);
  }

  stop(): void {
    for (const s of this.subs) s.dispose();
    this.subs = [];
    this.recording = false;
    this.c.store.setState({ macro: { recording: false, hasMacro: this.steps.length > 0 } });
  }

  toggle(): void { if (this.recording) this.stop(); else this.start(); }

  play(times = 1): void {
    const ed = this.c.activeEditor;
    if (!ed || this.steps.length === 0) { this.c.toast("No macro recorded."); return; }
    if (this.recording) this.stop();
    ed.pushUndoStop();
    for (let n = 0; n < times; n++) {
      for (const s of this.steps) {
        if (s.type === "type") ed.trigger("macro", "type", { text: s.text });
        else if (s.type === "paste") ed.trigger("macro", "paste", { text: s.text });
        else ed.trigger("macro", s.id, s.args);
      }
    }
    ed.pushUndoStop();
  }

  playToEnd(): void {
    const ed = this.c.activeEditor;
    const model = ed?.getModel();
    if (!ed || !model) return;
    // Run until the cursor reaches the last line or stops moving (Notepad++ "Run until end of file").
    let guard = 0;
    let lastLine = -1;
    while (guard++ < 100_000) {
      const line = ed.getPosition()?.lineNumber ?? 1;
      if (line >= model.getLineCount() || line === lastLine) break;
      lastLine = line;
      this.play(1);
    }
  }
}
