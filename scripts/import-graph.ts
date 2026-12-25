import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { SourceFiles } from "./source-files";

interface ImportScanner {
  scanImports(source: string): { path: string }[];
}

declare const Bun: {
  version: string;
  resolveSync(specifier: string, folder: string): string;
  Transpiler: new (options: { loader: "ts" | "tsx" }) => ImportScanner;
};

const CACHE_VERSION = 2;
const LARGEST_CACHE = 60_000;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/u;
const JSX_FILE = /x$/u;
const PATH_ALIASES = [
  ["@openbot/renderer-preview", "apps/auth-api/src/types/renderer-preview.d.ts"],
  ["@openbot/renderer-web", "apps/auth-api/src/types/renderer-web.d.ts"],
  ["@/assets/", "apps/mobile/assets/"],
  ["@/", "apps/mobile/src/"],
] as const;
const REPOSITORY_SPECIFIER = /^(\.|@\/|@openbot\/)/u;
const WRITTEN_SPECIFIER = /\b(?:from|import|require)\s*\(?\s*(["'])([^"'\n]+)\1/gu;
const RESOLVED_ENDINGS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", "/index.ts", "/index.tsx"];

export class ImportGraph {
  readonly #sources: SourceFiles;
  readonly #cachePath: string;
  readonly #cache: Map<string, string[]>;
  readonly #used = new Map<string, string[]>();
  readonly #imports = new Map<string, readonly string[]>();
  readonly #resolved = new Map<string, readonly string[]>();
  readonly #scanners = {
    jsx: new Bun.Transpiler({ loader: "tsx" }),
    plain: new Bun.Transpiler({ loader: "ts" }),
  };
  #cacheChanged = false;

  constructor(sources: SourceFiles, cachePath = defaultCachePath()) {
    this.#sources = sources;
    this.#cachePath = cachePath;
    this.#cache = readCache(cachePath);
  }

  reachableFrom(file: string): ReadonlySet<string> {
    const reached = new Set([file]);
    for (const next of reached) for (const imported of this.importsOf(next)) reached.add(imported);
    return reached;
  }

  importsOf(file: string): readonly string[] {
    const known = this.#imports.get(file);
    if (known) return known;
    const readable = SCRIPT_FILE.test(file) && !this.#sources.deleted.has(file);
    const imports = readable ? this.#specifiersOf(file).flatMap((specifier) => this.#resolve(specifier, file)) : [];
    this.#imports.set(file, imports);
    return imports;
  }

  importsWithTypesOf(file: string): readonly string[] {
    if (!SCRIPT_FILE.test(file) || this.#sources.deleted.has(file)) return [];
    const source = readFileSync(join(this.#sources.root, file), "utf8");
    const specifiers = [...source.matchAll(WRITTEN_SPECIFIER)].map(([, , path = ""]) => withoutQuery(path));
    return [...new Set(specifiers)]
      .filter((path) => REPOSITORY_SPECIFIER.test(path))
      .flatMap((specifier) => this.#resolve(specifier, file));
  }

  saveCache(): void {
    if (!this.#cacheChanged) return;
    const entries = this.#cache.size > LARGEST_CACHE ? this.#used : this.#cache;
    const temporary = `${this.#cachePath}.${process.pid}`;
    try {
      mkdirSync(dirname(this.#cachePath), { recursive: true });
      writeFileSync(temporary, JSON.stringify(Object.fromEntries(entries)));
      renameSync(temporary, this.#cachePath);
    } catch (error) {
      process.stderr.write(`Could not save the import cache: ${error instanceof Error ? error.message : error}\n`);
    }
  }

  #specifiersOf(file: string): string[] {
    const jsx = JSX_FILE.test(file);
    const blob = this.#sources.uncommitted.has(file) ? undefined : this.#sources.blobs.get(file);
    const key = blob && (jsx ? `${blob}x` : blob);
    const cached = key ? this.#cache.get(key) : undefined;
    const specifiers = cached ?? this.#scan(file, jsx);
    if (key) {
      this.#used.set(key, specifiers);
      if (!cached) {
        this.#cache.set(key, specifiers);
        this.#cacheChanged = true;
      }
    }
    return specifiers;
  }

  #scan(file: string, jsx: boolean): string[] {
    const source = readFileSync(join(this.#sources.root, file), "utf8");
    const scanner = jsx ? this.#scanners.jsx : this.#scanners.plain;
    try {
      return scanner
        .scanImports(source)
        .map((found) => withoutQuery(found.path))
        .filter((path) => REPOSITORY_SPECIFIER.test(path));
    } catch (error) {
      throw new Error(`Could not read the imports of ${file}.`, { cause: error });
    }
  }

  #resolve(specifier: string, importer: string): readonly string[] {
    const folder = dirname(join(this.#sources.root, importer));
    const key = specifier.startsWith(".") ? join(folder, specifier) : this.#withoutAlias(specifier);
    const known = this.#resolved.get(key);
    if (known) return known;
    const resolved = this.#resolveUncached(key, folder);
    this.#resolved.set(key, resolved);
    return resolved;
  }

  #withoutAlias(specifier: string): string {
    const [alias, target] = PATH_ALIASES.find(([prefix]) => specifier.startsWith(prefix)) ?? [];
    return alias ? join(this.#sources.root, `${target}${specifier.slice(alias.length)}`) : specifier;
  }

  #resolveUncached(specifier: string, folder: string): readonly string[] {
    try {
      const file = this.#inRepository(realpathSync(Bun.resolveSync(specifier, folder)));
      return file ? [file] : [];
    } catch (error) {
      if (!isAbsolute(specifier)) {
        throw new Error(`Could not find ${specifier}. Run bun install --frozen-lockfile.`, { cause: error });
      }
      const missing = this.#inRepository(resolve(folder, specifier));
      if (!missing) return [];
      return RESOLVED_ENDINGS.map((ending) => `${missing}${ending}`).filter((path) => this.#sources.deleted.has(path));
    }
  }

  #inRepository(path: string): string | null {
    const file = relative(this.#sources.root, path).split(sep).join("/");
    return file.startsWith("../") || file.split("/").includes("node_modules") ? null : file;
  }
}

function withoutQuery(specifier: string): string {
  return specifier.replace(/\?.*$/u, "");
}

function defaultCachePath(): string {
  return join(homedir(), ".cache", "openbot", `import-graph-${CACHE_VERSION}-bun-${Bun.version}.json`);
}

function readCache(path: string): Map<string, string[]> {
  try {
    const stored = JSON.parse(readFileSync(path, "utf8"));
    if (!isDynamicRecord(stored)) return new Map();
    const entries = Object.entries(stored).filter(
      (entry): entry is [string, string[]] => Array.isArray(entry[1]) && entry[1].every(isString),
    );
    return new Map(entries);
  } catch {
    return new Map();
  }
}
