/** X12/EDI helpers (spec §5.4): detect separators from the ISA header and split one segment per line. */

export interface X12Separators { element: string; segment: string; component: string; }

export function detectX12Separators(text: string): X12Separators | null {
  const start = text.indexOf("ISA");
  if (start < 0) return null;
  const isa = text.slice(start);
  const element = isa[3];
  if (!element || /[A-Za-z0-9 ]/.test(element)) return null;
  // ISA has 16 elements; the segment terminator follows ISA16 (the component separator).
  let count = 0;
  let i = 0;
  for (; i < isa.length && count < 16; i++) if (isa[i] === element) count++;
  const component = isa[i];
  const segment = isa[i + 1];
  if (!component || !segment) return null;
  return { element, component, segment: segment === "\r" || segment === "\n" ? "~" : segment };
}

export function splitX12Segments(text: string): string[] {
  const sep = detectX12Separators(text);
  const term = sep?.segment ?? "~";
  return text
    .split(term)
    .map((s) => s.replace(/^[\r\n]+|[\r\n]+$/g, ""))
    .filter((s) => s.length > 0);
}

export function formatX12(text: string): string {
  const sep = detectX12Separators(text);
  const term = sep?.segment ?? "~";
  return splitX12Segments(text).map((s) => s + term).join("\n");
}
