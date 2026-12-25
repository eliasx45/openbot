import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type ReleasedFiles, ReleaseModuleFiles } from "./release-module-files";

const ROOT = resolve(import.meta.dirname, "..");
const WORK = join(ROOT, ".openbot-build", "released-schema-fixtures");
const OUTPUT = join(ROOT, "src", "backend", "released-schemas", "releases.json");
const SCHEMA_MODULE = "src/backend/openbot-database-schema.ts";
const SHARED_PACKAGES = ["i18n"];
const FIRST_DATABASE_TAG = "v0.1.12";
const APPLIED_AT = "2026-01-01T00:00:00.000Z";

interface Dump {
  migrations: number[];
  objects: { type: string; name: string; sql: string }[];
}

interface SchemaModule {
  source: string;
  migrateOpenBotDatabase: (db: DatabaseSync, options: unknown) => void;
}

const unknownArguments = process.argv.slice(2).filter((argument) => argument !== "--check");
if (unknownArguments.length > 0) {
  process.stderr.write(
    `Unknown argument ${unknownArguments.join(" ")}. Usage: bun scripts/released-schema-fixtures.ts [--check]\n`,
  );
  process.exit(2);
}

function dumpDatabase(schema: SchemaModule, db: DatabaseSync): Dump {
  schema.migrateOpenBotDatabase(
    db,
    schema.source.includes("OpenBotMigrationOptions") ? { appliedAt: APPLIED_AT } : APPLIED_AT,
  );
  const shadowTables = new Set(
    db
      .prepare("SELECT name FROM pragma_table_list WHERE type = 'shadow'")
      .all()
      .map((row) => String(row.name)),
  );
  const dump: Dump = {
    migrations: db
      .prepare("SELECT version FROM schema_migrations ORDER BY version")
      .all()
      .map((row) => Number(row.version)),
    objects: db
      .prepare(
        `SELECT type, name, sql FROM sqlite_master
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY rowid`,
      )
      .all()
      .filter((row) => !shadowTables.has(String(row.name)))
      .map((row) => ({
        type: String(row.type),
        name: String(row.name),
        sql: String(row.sql),
      })),
  };
  return dump;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function compareVersions(left: string, right: string): number {
  const a = left.slice(1).split(".").map(Number);
  const b = right.slice(1).split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function releaseTags(): string[] {
  return git("tag", "--list", "v*")
    .split("\n")
    .filter((tag) => /^v\d+\.\d+\.\d+$/u.test(tag))
    .filter((tag) => compareVersions(tag, FIRST_DATABASE_TAG) >= 0)
    .sort(compareVersions);
}

function codeOf(files: ReleasedFiles): string {
  return [...files]
    .filter(([path]) => !path.endsWith("/package.json"))
    .map(([path, { blob }]) => `${path} ${blob}`)
    .sort()
    .join("\n");
}

async function exportModule(directory: string, files: ReleasedFiles): Promise<string> {
  for (const [path, { content }] of files) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
  const workspaces = join(directory, "node_modules", "@openbot");
  await mkdir(workspaces, { recursive: true });
  const names = [...files.keys()].flatMap((path) => /^packages\/([^/]+)\/package\.json$/u.exec(path)?.[1] ?? []);
  for (const name of names) await symlink(join(directory, "packages", name), join(workspaces, name), "dir");
  return join(directory, SCHEMA_MODULE);
}

async function loadModule(directory: string, files: ReleasedFiles): Promise<SchemaModule> {
  const path = await exportModule(directory, files);
  const loaded: Pick<SchemaModule, "migrateOpenBotDatabase"> = await import(path);
  return {
    source: files.get(SCHEMA_MODULE)?.content.toString("utf8") ?? "",
    migrateOpenBotDatabase: loaded.migrateOpenBotDatabase,
  };
}

function hashOf(sql: string): string {
  return createHash("sha256").update(sql).digest("hex").slice(0, 16);
}

interface ReleasedSchema {
  migrations: number[];
  objects: string[];
}

type Item = number | string;

function encode(base: readonly Item[], list: readonly Item[]): (Item | [number, number])[] {
  const encoded: (Item | [number, number])[] = [];
  for (let index = 0; index < list.length; ) {
    let longest = { start: 0, length: 0 };
    base.forEach((_, start) => {
      let length = 0;
      while (start + length < base.length && base[start + length] === list[index + length]) length += 1;
      if (length > longest.length) longest = { start, length };
    });
    if (longest.length >= 2) {
      encoded.push([longest.start, longest.start + longest.length]);
      index += longest.length;
    } else {
      encoded.push(...list.slice(index, index + 1));
      index += 1;
    }
  }
  return encoded;
}

const statements: Record<string, string> = {};
function releasedSchema(dump: Dump): ReleasedSchema {
  const objects = dump.objects.map((object) => {
    const hash = hashOf(object.sql);
    statements[hash] = object.sql;
    return hash;
  });
  return { migrations: dump.migrations, objects };
}

const releases: object[] = [];
const empty: ReleasedSchema = { migrations: [], objects: [] };
let previous = { newInstall: empty, upgraded: empty };
const upgradedDatabase = new DatabaseSync(":memory:");
await rm(WORK, { recursive: true, force: true });
const filesOfReleases = new ReleaseModuleFiles(ROOT, SHARED_PACKAGES).importedFrom(releaseTags(), SCHEMA_MODULE);
let previousCode = "";
for (const [tag, files] of filesOfReleases) {
  const code = codeOf(files);
  if (code === previousCode) continue;
  previousCode = code;
  const schemaModule = await loadModule(join(WORK, tag), files);
  const newDatabase = new DatabaseSync(":memory:");
  const newInstall = releasedSchema(dumpDatabase(schemaModule, newDatabase));
  newDatabase.close();
  const upgraded = releasedSchema(dumpDatabase(schemaModule, upgradedDatabase));
  const current = { newInstall, upgraded };
  if (JSON.stringify(current) === JSON.stringify(previous)) continue;
  const change = (kind: keyof typeof current) => ({
    migrations: encode(previous[kind].migrations, current[kind].migrations),
    objects: encode(previous[kind].objects, current[kind].objects),
  });
  const sameAsNew = JSON.stringify(upgraded) === JSON.stringify(newInstall);
  releases.push({ tag, newInstall: change("newInstall"), ...(sameAsNew ? {} : { upgraded: change("upgraded") }) });
  previous = current;
  process.stderr.write(
    `${tag}: schema ${newInstall.migrations.at(-1)}, ${newInstall.objects.length} objects` +
      `${sameAsNew ? "" : `; upgraded: ${upgraded.objects.length} objects`}\n`,
  );
}
await rm(WORK, { recursive: true, force: true });

const sortedStatements = Object.fromEntries(Object.entries(statements).sort(([a], [b]) => a.localeCompare(b)));
const text = execFileSync(join(ROOT, "node_modules", ".bin", "biome"), ["format", `--stdin-file-path=${OUTPUT}`], {
  cwd: ROOT,
  encoding: "utf8",
  input: JSON.stringify({ releases, statements: sortedStatements }),
});
if (process.argv.includes("--check")) {
  const current = await readFile(OUTPUT, "utf8").catch(() => "");
  if (current !== text) {
    process.stderr.write(`${OUTPUT} is not up to date. Run: bun scripts/released-schema-fixtures.ts\n`);
    process.exit(1);
  }
} else {
  await writeFile(OUTPUT, text);
  process.stderr.write(`Wrote ${releases.length} release schemas, ${Object.keys(statements).length} statements.\n`);
}
