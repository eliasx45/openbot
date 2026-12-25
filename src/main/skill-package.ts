import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { SKILL_DESCRIPTION_MAX_LENGTH } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect, Schema } from "effect";
import { strFromU8, type UnzipFileFilter, unzipSync, type Zippable, zipSync } from "fflate";
import { parseDocument, parse as parseYaml } from "yaml";
import { causeHelpers } from "../backend/effect-boundary";

export const SKILL_FRONTMATTER = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;

const MEGABYTE = 1024 * 1024;
export const MAX_BYTES = 50 * MEGABYTE;
export const MAX_FILES = 1_000;
export const FINDER_METADATA_FILE = ".DS_Store";
const EXECUTABLE_ENTRY = { os: 3, attrs: 0o100755 * 0x10000 } as const;

export function tooManyFilesText(): string {
  return sourceText("error.skill.tooManyFiles", { limit: MAX_FILES });
}

export function expandedTooLargeText(): string {
  return sourceText("error.skill.expandedTooLarge", { limit: MAX_BYTES / MEGABYTE });
}

function packageTooLargeText(): string {
  return sourceText("error.skill.packageTooLarge", { limit: MAX_BYTES / MEGABYTE });
}

export function skillZippable(files: Record<string, Uint8Array>, executable: ReadonlySet<string>): Zippable {
  return Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => [name, executable.has(name) ? [bytes, EXECUTABLE_ENTRY] : bytes]),
  );
}

const RUNTIME_CACHE_FOLDERS = new Set(["__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"]);
export function isRuntimeCacheFolder(name: string): boolean {
  return RUNTIME_CACHE_FOLDERS.has(name);
}
export function isRuntimeCacheFile(path: string): boolean {
  return path.split("/").slice(0, -1).some(isRuntimeCacheFolder);
}

export const archiveDirectory = Effect.fn("SkillPackage.archiveDirectory")(function* (root: string) {
  const files: Record<string, Uint8Array> = {};
  const executable = new Set<string>();
  let expandedSize = 0;
  let fileCount = 0;
  function visit(directory: string): Effect.Effect<void, SkillArchiveFailure> {
    return Effect.gen(function* () {
      for (const entry of yield* archiveIO(() => readdir(directory, { withFileTypes: true }))) {
        if (entry.name === ".git" || entry.name === "node_modules" || entry.name === FINDER_METADATA_FILE) continue;
        const path = join(directory, entry.name);
        if (entry.isSymbolicLink())
          return yield* new SkillArchiveFailure({ cause: new Error(sourceText("error.skill.symlinks")) });
        if (entry.isDirectory()) {
          if (!isRuntimeCacheFolder(entry.name)) yield* visit(path);
        } else if (entry.isFile()) {
          fileCount += 1;
          if (fileCount > MAX_FILES) return yield* new SkillArchiveFailure({ cause: new Error(tooManyFilesText()) });
          const name = relative(root, path).replaceAll("\\", "/");
          const stats = yield* archiveIO(() => lstat(path));
          expandedSize += stats.size;
          if (stats.mode & 0o111) executable.add(name);
          if (expandedSize > MAX_BYTES)
            return yield* new SkillArchiveFailure({ cause: new Error(expandedTooLargeText()) });
          files[name] = new Uint8Array(yield* archiveIO(() => readFile(path)));
        } else return yield* new SkillArchiveFailure({ cause: new Error(sourceText("error.skill.irregularEntry")) });
      }
    });
  }
  yield* visit(root);
  const bytes = yield* Effect.try({
    try: () => zipSync(skillZippable(files, executable), { level: 6 }),
    catch: (cause) => new SkillArchiveFailure({ cause }),
  });
  if (bytes.byteLength > MAX_BYTES) return yield* new SkillArchiveFailure({ cause: new Error(packageTooLargeText()) });
  return bytes;
});

interface SkillPackageInfo {
  name: string;
  description: string;
  slug: string;
  files: string[];
}

export function inspectSkillMarkdown(markdown: string): SkillPackageInfo {
  return inspectSkillFile(new TextEncoder().encode(markdown), ["SKILL.md"]);
}

export function inspectArchive(bytes: Uint8Array): SkillPackageInfo {
  const { files, names } = readSkillArchive(bytes);
  return inspectSkillFile(files["SKILL.md"], names);
}

export function inspectSkillFile(skillFile: Uint8Array | undefined, names: readonly string[]): SkillPackageInfo {
  if (!skillFile) throw new Error(sourceText("error.skill.missingSkillFile"));
  const text = new TextDecoder("utf-8", { fatal: true }).decode(skillFile);
  const match = text.match(SKILL_FRONTMATTER);
  if (!match) throw new Error(sourceText("error.skill.frontmatterMissing"));
  const metadata = parseYaml(match[1] ?? "");
  if (!isDynamicRecord(metadata)) throw new Error(sourceText("error.skill.metadataInvalid"));
  const name = isString(metadata.name) ? metadata.name.trim() : "";
  const description = isString(metadata.description) ? metadata.description.trim() : "";
  if (!name || name.length > 80 || !description || description.length > SKILL_DESCRIPTION_MAX_LENGTH)
    throw new Error(sourceText("error.skill.nameAndDescriptionRequired"));
  return { name, description, slug: slugify(name), files: [...names].sort() };
}

export function renameSkill(
  files: ReadonlyArray<readonly [string, Uint8Array]>,
  taken: (slug: string, name: string) => boolean,
  attempts: number,
) {
  const index = files.findIndex(([name]) => name === "SKILL.md");
  const from = skillMarkdownName(files[index]?.[1]);
  for (let number = 2; number <= attempts; number++) {
    const name = numberedSkillName(from, number);
    const skillFile = withSkillMarkdownName(files[index]?.[1], name);
    const { slug } = inspectArchive(zipSync({ "SKILL.md": skillFile }));
    if (!taken(slug, name))
      return {
        files: files.map((file, at) => (at === index ? (["SKILL.md", skillFile] as const) : file)),
        slug,
        from,
        name,
      };
  }
  throw new Error(sourceText("error.skill.localNameTaken"));
}

export function normalizedFiles(bytes: Uint8Array): Record<string, Uint8Array> {
  return readSkillArchive(bytes).files;
}

interface SkillArchive {
  names: string[];
  files: Record<string, Uint8Array>;
  executable: Set<string>;
}

export function readSkillArchive(bytes: Uint8Array, isWanted: (name: string) => boolean = () => true): SkillArchive {
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) throw new Error(packageTooLargeText());
  const names = archiveFileNames(bytes);
  const raw = unzipSkill(bytes, ({ name: rawName }) => {
    const name = names.get(rawName);
    return name !== undefined && isWanted(name);
  });
  const executableEntries = executableArchiveEntries(bytes);
  const files: Record<string, Uint8Array> = {};
  const executable = new Set<string>();
  for (const [rawName, name] of names) {
    const data = raw[rawName];
    if (data) files[name] = data;
    if (executableEntries.has(rawName)) executable.add(name);
  }
  return { names: [...new Set(names.values())], files, executable };
}

function archiveFileNames(bytes: Uint8Array): Map<string, string> {
  const rawNames: string[] = [];
  let expandedSize = 0;
  unzipSkill(bytes, (file) => {
    if (!file.name.endsWith("/")) rawNames.push(file.name);
    expandedSize += file.compression === 0 ? file.size : file.originalSize;
    return false;
  });
  if (!rawNames.length) throw new Error(sourceText("error.skill.fileCountInvalid"));
  if (rawNames.length > MAX_FILES) throw new Error(tooManyFilesText());
  if (expandedSize > MAX_BYTES) throw new Error(expandedTooLargeText());
  const roots = new Set(rawNames.map((name) => name.replaceAll("\\", "/").split("/")[0]));
  const wrapper = roots.size === 1 && rawNames.every((name) => name.includes("/")) ? [...roots][0] : null;
  const names = new Map<string, string>();
  for (const rawName of rawNames) {
    const name = (wrapper ? rawName.slice(wrapper.length + 1) : rawName).replaceAll("\\", "/");
    if (isUnsafeArchivePath(name)) throw new Error(sourceText("error.skill.unsafeFile", { name }));
    names.set(rawName, name);
  }
  return names;
}

function unzipSkill(bytes: Uint8Array, filter: UnzipFileFilter): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, { filter });
  } catch {
    throw new Error(sourceText("error.skill.zipInvalid"));
  }
}

const TOP_LEVEL_VALUE = /^([A-Za-z][\w-]*):[ \t]+(\S.*)$/u;
const NOT_PLAIN = /^["'|>[{&*!%@`#]/u;

function parsesAsYaml(text: string): boolean {
  try {
    parseYaml(text);
    return true;
  } catch {
    return false;
  }
}

export function withQuotedFrontmatter(bytes: Uint8Array): Uint8Array {
  const skillFile = readSkillArchive(bytes, (name) => name === "SKILL.md").files["SKILL.md"];
  const quoted = skillFile && quotedSkillMarkdown(skillFile);
  if (!quoted) return bytes;
  const { files, executable } = readSkillArchive(bytes);
  return zipSync(skillZippable({ ...files, "SKILL.md": quoted }, executable), { level: 6 });
}

function strictUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function quotedSkillMarkdown(skillFile: Uint8Array): Uint8Array | null {
  const text = strictUtf8(skillFile);
  if (text === null) return null;
  const match = SKILL_FRONTMATTER.exec(text);
  const frontmatter = match?.[1];
  if (!match || frontmatter === undefined || parsesAsYaml(frontmatter)) return null;
  const quoted = frontmatter
    .split("\n")
    .map((line) => {
      const value = TOP_LEVEL_VALUE.exec(line.trimEnd());
      const key = value?.[1];
      const plain = value?.[2];
      if (key === undefined || plain === undefined || NOT_PLAIN.test(plain) || !/:(?:\s|$)/u.test(plain)) return line;
      return `${key}: ${JSON.stringify(plain)}`;
    })
    .join("\n");
  if (!parsesAsYaml(quoted)) return null;
  const head = match[0].replace(frontmatter, () => quoted);
  return new TextEncoder().encode(`${head}${text.slice(match[0].length)}`);
}

function executableArchiveEntries(bytes: Uint8Array): Set<string> {
  const u16 = (at: number) => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
  const u32 = (at: number) => (u16(at) | (u16(at + 2) << 16)) >>> 0;
  const names = new Set<string>();
  let end = bytes.byteLength - 22;
  while (end > 0 && u32(end) !== 0x06054b50) end -= 1;
  let count = u16(end + 8);
  let offset = u32(end + 16);
  if (u32(end - 20) === 0x07064b50 && u32(u32(end - 12)) === 0x06064b50) {
    const zip64End = u32(end - 12);
    count = u32(zip64End + 32);
    offset = u32(zip64End + 48);
  }
  for (let index = 0; index < count && u32(offset) === 0x02014b50; index += 1) {
    const os = bytes[offset + 5];
    const nameLength = u16(offset + 28);
    const name = strFromU8(bytes.subarray(offset + 46, offset + 46 + nameLength), !(u16(offset + 8) & 0x800));
    if ((os === 3 || os === 19) && (u32(offset + 38) >>> 16) & 0o111) names.add(name);
    offset += 46 + nameLength + u16(offset + 30) + u16(offset + 32);
  }
  return names;
}

export function isUnsafeArchivePath(name: string): boolean {
  const parts = name.split("/");
  const file = parts.at(-1)?.toLowerCase() ?? "";
  return (
    !name ||
    name.startsWith("/") ||
    parts.some((part) => !part || part === "." || part === "..") ||
    parts.includes(".git") ||
    parts.includes("node_modules") ||
    file.startsWith(".env") ||
    /private.*key/iu.test(file) ||
    /\.(?:zip|tar|tgz|gz|7z|rar)$/iu.test(file)
  );
}

export function sameSkillFiles(a: Record<string, Uint8Array>, b: Record<string, Uint8Array>): boolean {
  const names = Object.keys(a);
  if (names.length !== Object.keys(b).length) return false;
  return names.every((name) => {
    const other = b[name];
    return other !== undefined && Buffer.from(a[name] ?? []).equals(Buffer.from(other));
  });
}

function skillMarkdownName(skillFile: Uint8Array | undefined): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(skillFile);
  return String(parseDocument(text.match(SKILL_FRONTMATTER)?.[1] ?? "").get("name")).trim();
}

function withSkillMarkdownName(skillFile: Uint8Array | undefined, name: string): Uint8Array {
  const readable = skillFile && (quotedSkillMarkdown(skillFile) ?? skillFile);
  const text = new TextDecoder("utf-8", { fatal: true }).decode(readable);
  const match = text.match(SKILL_FRONTMATTER);
  return new TextEncoder().encode(
    `---\n${frontmatterWithName(match?.[1] ?? "", name)}---\n${text.slice(match?.[0].length ?? 0)}`,
  );
}

function frontmatterWithName(frontmatter: string, name: string): string {
  try {
    const document = parseDocument(frontmatter);
    document.set("name", name);
    return document.toString({ lineWidth: 0 });
  } catch {
    return `${frontmatter.replace(/^name:[^\r\n]*/mu, () => `name: ${JSON.stringify(name)}`)}\n`;
  }
}

function numberedSkillName(name: string, number: number): string {
  return `${name.slice(0, 56).trimEnd()} ${number}`;
}

export function numberedSkillBundle(bytes: Uint8Array, number: number): Uint8Array {
  const { files, executable } = readSkillArchive(bytes);
  const from = inspectArchive(bytes).slug;
  const skillFile = withSkillMarkdownName(
    files["SKILL.md"],
    numberedSkillName(skillMarkdownName(files["SKILL.md"]), number),
  );
  const to = inspectArchive(zipSync({ "SKILL.md": skillFile })).slug;
  const children = new Set(
    Object.keys(files).flatMap((path) => {
      const child = /^skills\/([^/]+)\/SKILL\.md$/u.exec(path)?.[1];
      return child?.startsWith(`${from}-`) ? [child] : [];
    }),
  );
  const renamed: Record<string, Uint8Array> = {};
  const renamedExecutable = new Set<string>();
  for (const [path, data] of Object.entries(files)) {
    const [root, child = "", ...rest] = path.split("/");
    const folder = root === "skills" && children.has(child) ? `${to}${child.slice(from.length)}` : null;
    const target = folder ? ["skills", folder, ...rest].join("/") : path;
    renamed[target] =
      path === "SKILL.md"
        ? skillFile
        : folder && rest.join("/") === "SKILL.md" && strictUtf8(data) !== null && skillMarkdownName(data) === child
          ? withSkillMarkdownName(data, folder)
          : data;
    if (executable.has(path)) renamedExecutable.add(target);
  }
  return zipSync(skillZippable(renamed, renamedExecutable), { level: 6 });
}

export function isSkillSlugOfName(slug: string, name: string): boolean {
  return slug === slugify(name) || slug === slugify(name, { keepAccentMarks: true });
}

function slugify(name: string, { keepAccentMarks = false } = {}): string {
  const decomposed = name.toLowerCase().normalize("NFKD");
  const value = (keepAccentMarks ? decomposed : decomposed.replace(/\p{M}/gu, ""))
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-|-$/gu, "")
    .slice(0, 64);
  if (value) return value;
  const trimmed = name.trim();
  if (!trimmed) throw new Error(sourceText("error.skill.slugInvalid"));
  return `skill-${createHash("sha256").update(trimmed).digest("hex").slice(0, 12)}`;
}

export class SkillArchiveFailure extends Schema.TaggedError<SkillArchiveFailure>()("SkillArchiveFailure", {
  cause: Schema.Defect(),
}) {}

const { io: archiveIO } = causeHelpers(SkillArchiveFailure);
