import type { EncodingName, Eol, FileRef, FileSystemProvider, TextFileInfo } from "../providers";
import { decodeFile, encodeFile } from "./encoding";

/** Spec §3 read(): bytes from the provider, decoded once in core. */
export async function readTextFile(fs: FileSystemProvider, ref: FileRef, forced?: EncodingName): Promise<TextFileInfo> {
  return decodeFile(await fs.readBytes(ref), forced);
}

/** Spec §3 write(). */
export async function writeTextFile(fs: FileSystemProvider, ref: FileRef, text: string, opts: { encoding: EncodingName; eol: Eol }): Promise<void> {
  await fs.writeBytes(ref, encodeFile(text, opts.encoding, opts.eol));
}
