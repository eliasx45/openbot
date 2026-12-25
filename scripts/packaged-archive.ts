import { readFile } from "node:fs/promises";
import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";

const LIBRARIES_LOADED_AT_RUN_TIME = [
  "@1password/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "@betteroffice/xlsx",
  "@indutny/simple-windows-notifications",
  "@jitl/quickjs-wasmfile-release-sync",
  "@lydell/node-pty",
  "@norbert_bodziony/bloub",
  "@solidjs/web",
  "effect",
  "electron-updater",
  "koffi",
  "solid-js",
  "ws",
];

interface Archive {
  readonly bytes: Buffer;
  readonly files: DynamicRecord;
  readonly contentStart: number;
}

export async function verifyPackagedLibraries(archivePath: string): Promise<void> {
  const { files } = await readArchive(archivePath);
  const { dependencies } = JSON.parse(await readFile("package.json", "utf8"));
  if (!isDynamicRecord(dependencies)) throw new Error("package.json has no dependencies.");
  const required = new Set([...LIBRARIES_LOADED_AT_RUN_TIME, ...Object.keys(dependencies)]);
  const missing = [...required].filter(
    (name) => !archiveEntry(files, ["node_modules", ...name.split("/"), "package.json"]),
  );
  if (missing.length > 0) {
    throw new Error(
      `The app loads these libraries at run time, but ${archivePath} does not contain them: ${missing.join(", ")}. Put them in the root "dependencies".`,
    );
  }
}

export async function readArchivedFile(archivePath: string, name: string): Promise<string> {
  const { bytes, files, contentStart } = await readArchive(archivePath);
  const entry = archiveEntry(files, [name]);
  if (!entry || !isString(entry.offset) || !isNumber(entry.size)) {
    throw new Error(`${archivePath} does not contain ${name}.`);
  }
  const start = contentStart + Number(entry.offset);
  return bytes.toString("utf8", start, start + entry.size);
}

async function readArchive(path: string): Promise<Archive> {
  const bytes = await readFile(path);
  const headerSize = bytes.readUInt32LE(4);
  const headerJsonLength = bytes.readUInt32LE(12);
  const header = JSON.parse(bytes.toString("utf8", 16, 16 + headerJsonLength));
  if (!isDynamicRecord(header) || !isDynamicRecord(header.files)) throw new Error(`${path} has no asar file table.`);
  return { bytes, files: header.files, contentStart: 8 + headerSize };
}

function archiveEntry(files: DynamicRecord, segments: readonly string[]): DynamicRecord | undefined {
  const [first, ...rest] = segments;
  const entry = first === undefined ? undefined : files[first];
  if (!isDynamicRecord(entry)) return undefined;
  if (rest.length === 0) return entry;
  return isDynamicRecord(entry.files) ? archiveEntry(entry.files, rest) : undefined;
}
