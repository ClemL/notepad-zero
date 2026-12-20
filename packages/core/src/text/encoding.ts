import type { EncodingName, Eol, TextFileInfo } from "../providers";

/** Windows-1252 code points for bytes 0x80..0x9F (undefined bytes map to the C1 control). */
const CP1252_HIGH: number[] = [
  0x20ac, 0x81, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x8d, 0x017d, 0x8f,
  0x90, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x9d, 0x017e, 0x0178,
];
const CP1252_REVERSE = new Map<number, number>(CP1252_HIGH.map((cp, i) => [cp, 0x80 + i]));

export const ENCODING_LABELS: Record<EncodingName, string> = {
  "utf-8": "UTF-8",
  "utf-8-bom": "UTF-8 with BOM",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "windows-1252": "Windows-1252",
};

export const ALL_ENCODINGS = Object.keys(ENCODING_LABELS) as EncodingName[];

export function hasBom(enc: EncodingName): boolean {
  return enc === "utf-8-bom" || enc === "utf-16le" || enc === "utf-16be";
}

/** True when the bytes form valid UTF-8 (strict, no overlongs or surrogates). */
export function isValidUtf8(b: Uint8Array, start = 0): boolean {
  let i = start;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (c < 0x80) { i++; continue; }
    let need: number;
    let min: number;
    if (c >= 0xc2 && c <= 0xdf) { need = 1; min = 0x80; }
    else if (c >= 0xe0 && c <= 0xef) { need = 2; min = 0x800; }
    else if (c >= 0xf0 && c <= 0xf4) { need = 3; min = 0x10000; }
    else return false;
    let cp = c & (need === 1 ? 0x1f : need === 2 ? 0x0f : 0x07);
    for (let k = 1; k <= need; k++) {
      const cc = b[i + k];
      if (cc === undefined || (cc & 0xc0) !== 0x80) return false;
      cp = (cp << 6) | (cc & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return false;
    i += need + 1;
  }
  return true;
}

/**
 * Detects encoding. Order: BOM, UTF-16 without BOM (NUL-byte pattern), strict UTF-8, else Windows-1252.
 * Mirrors the practical subset of chardet that matters for Windows text files.
 */
export function detectEncoding(b: Uint8Array): EncodingName {
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return "utf-8-bom";
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return "utf-16be";
  // UTF-16 without BOM: lots of NULs in odd (LE) or even (BE) positions within the first 4 KB.
  const sample = Math.min(b.length, 4096) & ~1;
  if (sample >= 4) {
    let evenNul = 0;
    let oddNul = 0;
    for (let i = 0; i < sample; i += 2) {
      if (b[i] === 0) evenNul++;
      if (b[i + 1] === 0) oddNul++;
    }
    const pairs = sample / 2;
    if (oddNul / pairs > 0.4 && evenNul / pairs < 0.05) return "utf-16le";
    if (evenNul / pairs > 0.4 && oddNul / pairs < 0.05) return "utf-16be";
  }
  return isValidUtf8(b) ? "utf-8" : "windows-1252";
}

function decodeUtf16(b: Uint8Array, start: number, le: boolean): string {
  const len = (b.length - start) >> 1;
  const chunks: string[] = [];
  const CHUNK = 8192;
  for (let off = 0; off < len; off += CHUNK) {
    const end = Math.min(len, off + CHUNK);
    const codes = new Array<number>(end - off);
    for (let i = off; i < end; i++) {
      const p = start + i * 2;
      codes[i - off] = le ? b[p] | (b[p + 1] << 8) : (b[p] << 8) | b[p + 1];
    }
    chunks.push(String.fromCharCode(...codes));
  }
  return chunks.join("");
}

export function decode(b: Uint8Array, enc: EncodingName): string {
  switch (enc) {
    case "utf-8":
    case "utf-8-bom": {
      const start = b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
      return new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(b.subarray(start));
    }
    case "utf-16le": {
      const start = b.length >= 2 && b[0] === 0xff && b[1] === 0xfe ? 2 : 0;
      return decodeUtf16(b, start, true);
    }
    case "utf-16be": {
      const start = b.length >= 2 && b[0] === 0xfe && b[1] === 0xff ? 2 : 0;
      return decodeUtf16(b, start, false);
    }
    case "windows-1252": {
      const chunks: string[] = [];
      const CHUNK = 8192;
      for (let off = 0; off < b.length; off += CHUNK) {
        const end = Math.min(b.length, off + CHUNK);
        const codes = new Array<number>(end - off);
        for (let i = off; i < end; i++) {
          const c = b[i];
          codes[i - off] = c >= 0x80 && c <= 0x9f ? CP1252_HIGH[c - 0x80] : c;
        }
        chunks.push(String.fromCharCode(...codes));
      }
      return chunks.join("");
    }
  }
}

export class UnencodableCharacterError extends Error {
  constructor(public readonly char: string, public readonly index: number) {
    super(`Character "${char}" (U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}) at offset ${index} cannot be represented in Windows-1252.`);
  }
}

export function encode(text: string, enc: EncodingName): Uint8Array {
  switch (enc) {
    case "utf-8":
      return new TextEncoder().encode(text);
    case "utf-8-bom": {
      const body = new TextEncoder().encode(text);
      const out = new Uint8Array(body.length + 3);
      out.set([0xef, 0xbb, 0xbf]);
      out.set(body, 3);
      return out;
    }
    case "utf-16le":
    case "utf-16be": {
      const le = enc === "utf-16le";
      const out = new Uint8Array(2 + text.length * 2);
      out[0] = le ? 0xff : 0xfe;
      out[1] = le ? 0xfe : 0xff;
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        const p = 2 + i * 2;
        if (le) { out[p] = c & 0xff; out[p + 1] = c >> 8; }
        else { out[p] = c >> 8; out[p + 1] = c & 0xff; }
      }
      return out;
    }
    case "windows-1252": {
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (c < 0x80 || (c >= 0xa0 && c <= 0xff)) out[i] = c;
        else {
          const m = CP1252_REVERSE.get(c);
          if (m === undefined) throw new UnencodableCharacterError(text[i], i);
          out[i] = m;
        }
      }
      return out;
    }
  }
}

/** Dominant line ending. Files with no line breaks default to CRLF (Windows-first). */
export function detectEol(text: string, fallback: Eol = "CRLF"): Eol {
  let crlf = 0;
  let lf = 0;
  const limit = Math.min(text.length, 1_000_000);
  for (let i = 0; i < limit; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++;
      else lf++;
    }
  }
  if (crlf === 0 && lf === 0) return fallback;
  return crlf >= lf ? "CRLF" : "LF";
}

export function normalizeEol(text: string, eol: Eol): string {
  const lfOnly = text.replace(/\r\n?/g, "\n");
  return eol === "LF" ? lfOnly : lfOnly.replace(/\n/g, "\r\n");
}

/** Decodes a file's bytes, detecting encoding (unless forced) and EOL. Line breaks are kept as-is. */
export function decodeFile(bytes: Uint8Array, forced?: EncodingName): TextFileInfo {
  let encoding = forced;
  let raw: string | undefined;
  if (!encoding) {
    const bomOrUtf16 = detectBomOrUtf16(bytes);
    if (bomOrUtf16) encoding = bomOrUtf16;
    else {
      // Native strict UTF-8 validation is much faster than a JS byte loop on large files.
      try {
        raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        encoding = "utf-8";
      } catch {
        encoding = "windows-1252";
      }
    }
  }
  raw ??= decode(bytes, encoding);
  const eol = detectEol(raw);
  return { text: raw, encoding, eol, bom: hasBom(encoding), size: bytes.length };
}

function detectBomOrUtf16(b: Uint8Array): EncodingName | null {
  const enc = detectEncoding(b.length > 8192 ? b.subarray(0, 8192) : b);
  // detectEncoding on a prefix can only be trusted for BOM/UTF-16; UTF-8 vs 1252 needs the whole file.
  return enc === "utf-8" || enc === "windows-1252" ? null : enc;
}

/** Encodes editor text for disk, applying the tab's EOL and encoding. */
export function encodeFile(text: string, encoding: EncodingName, eol: Eol): Uint8Array {
  return encode(normalizeEol(text, eol), encoding);
}

/** Incremental decoder for appended data (tail mode): partial multi-byte sequences carry over between chunks. */
export function createStreamDecoder(enc: EncodingName): (bytes: Uint8Array) => string {
  const d = new TextDecoder(enc === "utf-8-bom" ? "utf-8" : enc, { fatal: false });
  return (bytes) => d.decode(bytes, { stream: true });
}
