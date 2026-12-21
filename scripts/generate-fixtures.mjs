#!/usr/bin/env node
// Generates the test fixtures from spec §9.4 into fixtures/generated/ (git-ignored; large files are not committed).
//   node scripts/generate-fixtures.mjs            # everything
//   node scripts/generate-fixtures.mjs --small    # skip the 100 MB log and 500k-row CSV
import { mkdirSync, writeFileSync, createWriteStream } from "node:fs";
import { join, resolve } from "node:path";
import { once } from "node:events";

const out = resolve(import.meta.dirname, "..", "fixtures", "generated");
mkdirSync(out, { recursive: true });
const small = process.argv.includes("--small");
const text = "Ünïcödé line: café, naïve, €5\nSecond line\n";

const utf16 = (s, be) => {
  const b = Buffer.alloc(s.length * 2);
  for (let i = 0; i < s.length; i++) be ? b.writeUInt16BE(s.charCodeAt(i), i * 2) : b.writeUInt16LE(s.charCodeAt(i), i * 2);
  return b;
};
const cp1252 = (s) => Buffer.from([...s].map((ch) => (ch === "€" ? 0x80 : ch.charCodeAt(0))));
const crlf = (s) => s.replace(/\n/g, "\r\n");

writeFileSync(join(out, "utf8-lf.txt"), Buffer.from(text, "utf8"));
writeFileSync(join(out, "utf8-crlf.txt"), Buffer.from(crlf(text), "utf8"));
writeFileSync(join(out, "utf8-bom.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(crlf(text), "utf8")]));
writeFileSync(join(out, "utf16le-bom.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), utf16(crlf(text), false)]));
writeFileSync(join(out, "utf16be-bom.txt"), Buffer.concat([Buffer.from([0xfe, 0xff]), utf16(text, true)]));
writeFileSync(join(out, "windows-1252.txt"), cp1252(crlf(text)));

// Deeply nested JSON (depth 200) and a JSON Lines file.
let nested = { leaf: true };
for (let i = 0; i < 200; i++) nested = { level: i, child: nested, items: [i, { n: i }] };
writeFileSync(join(out, "nested.json"), JSON.stringify(nested, null, 2));
writeFileSync(join(out, "rows.jsonl"), Array.from({ length: 1000 }, (_, i) => JSON.stringify({ id: i, name: `row ${i}`, address: { city: i % 2 ? "Boston" : "Arlington" } })).join("\n"));

async function stream(name, total, line) {
  const ws = createWriteStream(join(out, name));
  for (let i = 0; i < total; i++) if (!ws.write(line(i))) await once(ws, "drain");
  ws.end();
  await once(ws, "finish");
}

if (!small) {
  // ~100 MB log file.
  await stream("big.log", 1_000_000, (i) => `2026-12-20T08:${String(i % 60).padStart(2, "0")}:00.000Z INFO  worker-${i % 16} processed batch ${i} in ${i % 997} ms; status=OK; padding=${"x".repeat(20)}\n`);
  // 500k-row CSV with quoted fields and embedded delimiters.
  await stream("rows-500k.csv", 500_001, (i) => (i === 0 ? "id,ndc,pharmacy,qty,amount,filled\n" : `${i},"${String(i * 7919).padStart(11, "0")}","Pharmacy ${i % 500}, Inc.",${i % 90},${(i * 1.37).toFixed(2)},2026-${String((i % 12) + 1).padStart(2, "0")}-15\n`));
}
console.log(`Fixtures written to ${out}`);
