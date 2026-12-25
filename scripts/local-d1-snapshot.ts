import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SNAPSHOT_FORMAT = 1;
const UNUSED_SNAPSHOT_MS = 14 * 24 * 60 * 60 * 1000;
const D1_FOLDER = join("v3", "d1", "miniflare-D1DatabaseObject");
const MINIFLARE_METADATA = "metadata.sqlite";

interface SnapshotSource {
  databaseId: string;
  migrationsDirectory: string;
  build: (persistTo: string) => Promise<void>;
}

export async function restoreMigratedDatabase(persistTo: string, source: SnapshotSource): Promise<boolean> {
  if (process.env.CI) return false;
  try {
    const snapshot = await findOrBuildSnapshot(source);
    return placeInEmptyState(snapshot, join(persistTo, D1_FOLDER));
  } catch {
    return false;
  }
}

async function findOrBuildSnapshot(source: SnapshotSource): Promise<string> {
  const root = join(homedir(), ".cache", "openbot", "local-d1");
  const folder = join(root, snapshotKey(source));
  const known = existsSync(folder) ? databaseFile(folder) : undefined;
  if (known) {
    const now = new Date();
    utimesSync(folder, now, now);
    return known;
  }
  mkdirSync(root, { recursive: true });
  removeUnusedSnapshots(root);
  const state = mkdtempSync(join(tmpdir(), "openbot-local-d1-"));
  try {
    await source.build(state);
    const built = databaseFile(join(state, D1_FOLDER));
    if (!built) throw new Error("The migrated database has no file.");
    foldWriteAheadLog(built);
    const staged = join(root, `.${randomUUID()}`);
    mkdirSync(staged);
    copyFileSync(built, join(staged, basename(built)));
    try {
      renameSync(staged, folder);
    } catch (error) {
      rmSync(staged, { recursive: true, force: true });
      if (!existsSync(folder)) throw error;
    }
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
  const saved = databaseFile(folder);
  if (!saved) throw new Error("The snapshot has no database file.");
  return saved;
}

function snapshotKey({ databaseId, migrationsDirectory }: SnapshotSource): string {
  const miniflare = createRequire(import.meta.url)("miniflare/package.json").version;
  const hash = createHash("sha256").update(JSON.stringify([SNAPSHOT_FORMAT, miniflare, databaseId]));
  for (const name of readdirSync(migrationsDirectory).sort()) {
    if (!name.endsWith(".sql")) continue;
    const sql = readFileSync(join(migrationsDirectory, name));
    hash.update(`${name}\n${sql.byteLength}\n`).update(sql);
  }
  return hash.digest("hex");
}

function databaseFile(folder: string): string | undefined {
  const name = readdirSync(folder).find((entry) => entry.endsWith(".sqlite") && entry !== MINIFLARE_METADATA);
  return name && join(folder, name);
}

function foldWriteAheadLog(file: string): void {
  const database = new DatabaseSync(file);
  try {
    database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    database.close();
  }
}

function placeInEmptyState(snapshot: string, folder: string): boolean {
  const target = join(folder, basename(snapshot));
  if ([target, `${target}-wal`, `${target}-shm`].some((path) => existsSync(path))) return false;
  mkdirSync(folder, { recursive: true });
  const staged = join(folder, `.${randomUUID()}`);
  try {
    copyFileSync(snapshot, staged);
    linkSync(staged, target);
  } finally {
    rmSync(staged, { force: true });
  }
  return true;
}

function removeUnusedSnapshots(root: string): void {
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    if (Date.now() - statSync(path).mtimeMs > UNUSED_SNAPSHOT_MS) rmSync(path, { recursive: true, force: true });
  }
}
