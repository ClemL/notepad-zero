/**
 * Normalizes appended text to LF line breaks across chunk boundaries (tail mode). A chunk that ends in "\r" may be
 * the first half of "\r\n", so that "\r" is held back until the next chunk shows what follows it.
 */
export class LineBreakNormalizer {
  private pendingCR = false;

  push(chunk: string): string {
    let s = this.pendingCR ? "\r" + chunk : chunk;
    this.pendingCR = s.endsWith("\r");
    if (this.pendingCR) s = s.slice(0, -1);
    return s.replace(/\r\n?/g, "\n");
  }

  /** Emits a held "\r" as a line break (used when no more data is expected). */
  flush(): string {
    if (!this.pendingCR) return "";
    this.pendingCR = false;
    return "\n";
  }

  reset(): void { this.pendingCR = false; }
}
