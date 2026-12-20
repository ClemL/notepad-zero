export type Severity = "error" | "warning" | "info" | "hint";

export interface Diagnostic {
  line: number; // 1-based
  col: number; // 1-based
  endLine: number;
  endCol: number;
  severity: Severity;
  ruleId: string;
  message: string;
  source?: string;
}

export interface WebLinter {
  readonly id: string;
  readonly languages: string[];
  lint(text: string, uri: string): Promise<Diagnostic[]>;
  format?(text: string, uri: string): Promise<string>;
}

/** Maps offsets to 1-based line/column. */
export class PositionMap {
  private readonly starts: number[] = [0];
  constructor(private readonly text: string) {
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) this.starts.push(i + 1);
  }
  pos(offset: number): { line: number; col: number } {
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, col: offset - this.starts[lo] + 1 };
  }
  diag(start: number, end: number, severity: Severity, ruleId: string, message: string, source: string): Diagnostic {
    const a = this.pos(start);
    const b = this.pos(Math.max(start, end));
    return { line: a.line, col: a.col, endLine: b.line, endCol: b.col, severity, ruleId, message, source };
  }
  get lineCount(): number {
    return this.starts.length;
  }
  lineStart(line: number): number {
    return this.starts[line - 1] ?? this.text.length;
  }
}
