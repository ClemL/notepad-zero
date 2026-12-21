import type { FileRef, FileSystemProvider, ReplacePreview, SearchHit, SearchProvider, SearchQuery } from "../providers";
import { buildRegex, DEFAULT_EXCLUDED_DIRS, findMatches, looksBinary, matchesFilter, replaceAllInText } from "./replaceEngine";
import { decodeFile, encodeFile } from "../text/encoding";

/**
 * Find/Replace in Files over any FileSystemProvider with listFolder (spec §4.2, web column:
 * "only inside a picked folder, slower"). The desktop build uses the Rust implementation instead.
 */
export class GenericSearchProvider implements SearchProvider {
  private lastPreview: { key: string; files: Map<string, { ref: FileRef; after: string; encoding: ReturnType<typeof decodeFile>["encoding"]; eol: ReturnType<typeof decodeFile>["eol"]; count: number }> } | null = null;

  constructor(private readonly fs: FileSystemProvider, private readonly maxFileBytes = 20 * 1024 * 1024) {}

  private async *files(root: FileRef, q: SearchQuery, signal?: AbortSignal): AsyncGenerator<FileRef> {
    if (!this.fs.listFolder) throw new Error("This platform cannot list folders.");
    for await (const f of this.fs.listFolder(root, { recursive: true, signal })) {
      if (signal?.aborted) return;
      if (f.kind === "directory") continue;
      const rel = f.path ?? f.name;
      if (rel.split(/[\\/]/).some((seg) => DEFAULT_EXCLUDED_DIRS.has(seg))) continue;
      if (!matchesFilter(rel, q.include, q.exclude)) continue;
      yield f;
    }
  }

  async search(root: FileRef, query: SearchQuery, onHit: (hit: SearchHit) => void, signal: AbortSignal): Promise<{ filesScanned: number }> {
    const re = buildRegex(query);
    let scanned = 0;
    let lastYield = performance.now();
    for await (const f of this.files(root, query, signal)) {
      if (signal.aborted) break;
      let bytes: Uint8Array;
      try { bytes = await this.fs.readBytes(f); } catch { continue; }
      scanned++;
      if (bytes.length > this.maxFileBytes || looksBinary(bytes)) continue;
      const { text } = decodeFile(bytes);
      for (const m of findMatches(text, re, 5000)) onHit({ file: f, line: m.line, column: m.column, length: m.length, preview: m.lineText });
      // Keep the UI responsive.
      if (performance.now() - lastYield > 30) { await new Promise((r) => setTimeout(r, 0)); lastYield = performance.now(); }
    }
    return { filesScanned: scanned };
  }

  async replaceAll(root: FileRef, query: SearchQuery, replacement: string, dryRun: boolean, only?: string[]): Promise<ReplacePreview> {
    const key = JSON.stringify([root.id, query, replacement]);
    if (dryRun) {
      const files = new Map<string, { ref: FileRef; after: string; encoding: ReturnType<typeof decodeFile>["encoding"]; eol: ReturnType<typeof decodeFile>["eol"]; count: number }>();
      const out: ReplacePreview = { files: [], totalReplacements: 0 };
      for await (const f of this.files(root, query)) {
        let bytes: Uint8Array;
        try { bytes = await this.fs.readBytes(f); } catch { continue; }
        if (bytes.length > this.maxFileBytes || looksBinary(bytes)) continue;
        const info = decodeFile(bytes);
        const { text, count } = replaceAllInText(info.text, query, replacement);
        if (count === 0) continue;
        files.set(f.id, { ref: f, after: text, encoding: info.encoding, eol: info.eol, count });
        out.files.push({ file: f, count, before: info.text, after: text });
        out.totalReplacements += count;
      }
      this.lastPreview = { key, files };
      return out;
    }
    if (!this.lastPreview || this.lastPreview.key !== key) throw new Error("Preview the replacement first.");
    const out: ReplacePreview = { files: [], totalReplacements: 0, written: 0, errors: [] };
    for (const [id, f] of this.lastPreview.files) {
      if (only && !only.includes(id)) continue;
      try {
        // Re-read to make sure the file did not change since the preview.
        const current = decodeFile(await this.fs.readBytes(f.ref));
        const { text, count } = replaceAllInText(current.text, query, replacement);
        if (text !== f.after) throw new Error("File changed since the preview; run the preview again.");
        await this.fs.writeBytes(f.ref, encodeFile(text, current.encoding, current.eol));
        out.written!++;
        out.totalReplacements += count;
      } catch (e) {
        out.errors!.push({ file: f.ref, message: (e as Error).message });
      }
    }
    this.lastPreview = null;
    return out;
  }
}
