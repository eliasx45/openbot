import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";

const MAX_DOWNLOAD_NAME_BYTES = 240;

export function downloadFileName(suggested: string): string {
  const name = basename(suggested)
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}._ -]/gu, "_");
  if (Buffer.byteLength(name) <= MAX_DOWNLOAD_NAME_BYTES) return name;
  const extension = extname(name);
  const keptExtension = Buffer.byteLength(extension) <= MAX_DOWNLOAD_NAME_BYTES / 4 ? extension : "";
  const stem = name.slice(0, name.length - keptExtension.length);
  return `${leadingUtf8Bytes(stem, MAX_DOWNLOAD_NAME_BYTES - Buffer.byteLength(keptExtension))}${keptExtension}`;
}

function leadingUtf8Bytes(value: string, limit: number): string {
  let kept = "";
  let size = 0;
  for (const character of value) {
    size += Buffer.byteLength(character);
    if (size > limit) break;
    kept += character;
  }
  return kept;
}

export function uniqueDownloadPath(root: string, name: string, reserved: Set<string>): string {
  const extension = extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  for (let suffix = 1; ; suffix += 1) {
    const candidate = join(root, suffix === 1 ? name : `${stem} (${suffix})${extension}`);
    if (!reserved.has(candidate) && !existsSync(candidate)) return candidate;
  }
}
