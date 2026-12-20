/** Text transforms (spec §4.7, P1). Sync except SHA-256 (WebCrypto). */

export function base64Encode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function base64Decode(s: string): string {
  const clean = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const padded = clean + "===".slice((clean.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export const urlEncode = (s: string) => encodeURIComponent(s);
export const urlDecode = (s: string) => decodeURIComponent(s.replace(/\+/g, " "));

/** Escapes text so it can be pasted inside a JSON string literal (without the surrounding quotes). */
export const jsonEscape = (s: string) => JSON.stringify(s).slice(1, -1);

export function jsonUnescape(s: string): string {
  const t = s.trim();
  const quoted = t.startsWith('"') && t.endsWith('"') ? t : `"${t.replace(/(^|[^\\])"/g, '$1\\"')}"`;
  return JSON.parse(quoted) as string;
}

export function jsonPretty(s: string, indent = 2): string {
  return JSON.stringify(JSON.parse(s), null, indent);
}

export function jsonMinify(s: string): string {
  return JSON.stringify(JSON.parse(s));
}

/** Pretty-prints XML with a tokenizer (no DOM dependency, so it also runs in workers and tests). */
export function xmlPretty(xml: string, indent = "  "): string {
  const tokens = xml.replace(/>\s+</g, "><").trim().match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) ?? [];
  const isOpen = (t: string) => /^<[^/!?]/.test(t) && !/\/>$/.test(t);
  const isClose = (t: string) => t.startsWith("</");
  let depth = 0;
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // <a>text</a> stays on one line
    if (isOpen(t) && tokens[i + 1] !== undefined && !tokens[i + 1].startsWith("<") && tokens[i + 2] !== undefined && isClose(tokens[i + 2])) {
      out.push(indent.repeat(depth) + t + tokens[i + 1].trim() + tokens[i + 2]);
      i += 2;
      continue;
    }
    if (isClose(t)) depth = Math.max(0, depth - 1);
    out.push(indent.repeat(depth) + t.trim());
    if (isOpen(t)) depth++;
  }
  return out.join("\n");
}

export async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const TRANSFORMS: Record<string, { title: string; run: (s: string) => string | Promise<string> }> = {
  base64Encode: { title: "Base64 Encode", run: base64Encode },
  base64Decode: { title: "Base64 Decode", run: base64Decode },
  urlEncode: { title: "URL Encode", run: urlEncode },
  urlDecode: { title: "URL Decode", run: urlDecode },
  jsonEscape: { title: "JSON Escape", run: jsonEscape },
  jsonUnescape: { title: "JSON Unescape", run: jsonUnescape },
  jsonPretty: { title: "JSON Pretty Print", run: (s) => jsonPretty(s) },
  jsonMinify: { title: "JSON Minify", run: jsonMinify },
  xmlPretty: { title: "XML Pretty Print", run: (s) => xmlPretty(s) },
  sha256: { title: "SHA-256 Hash", run: sha256Hex },
};
