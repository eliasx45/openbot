import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path/posix";
import { z } from "zod";

interface ImportScanner {
  scanImports(source: string): { path: string; kind: string }[];
}

declare const Bun: { Transpiler: new (options: { loader: "ts" }) => ImportScanner };

export interface ReleasedFile {
  blob: string;
  content: Buffer;
}

export type ReleasedFiles = ReadonlyMap<string, ReleasedFile>;

interface Wanted {
  tag: string;
  candidates: readonly string[];
}

interface Import {
  tag: string;
  importer: string;
  specifier: string;
}

const NEWLINE = 10;
const LARGEST_OUTPUT = 512 * 1024 * 1024;
const SCRIPT_FILE = /\.[cm]?[jt]s$/u;
const MODULE_ENDINGS = ["", ".ts", "/index.ts"];
const WORKSPACE_SPECIFIER = /^@openbot\/([^/]+)(\/.+)?$/u;
const packageSchema = z.object({ exports: z.record(z.string(), z.string()) });

export class ReleaseModuleFiles {
  readonly #root: string;
  readonly #sharedPackages: ReadonlySet<string>;
  readonly #scanner = new Bun.Transpiler({ loader: "ts" });
  readonly #blobs = new Map<string, string | null>();
  readonly #contents = new Map<string, Buffer>();
  readonly #specifiers = new Map<string, readonly string[]>();

  constructor(root: string, sharedPackages: readonly string[]) {
    this.#root = root;
    this.#sharedPackages = new Set(sharedPackages);
  }

  importedFrom(tags: readonly string[], entry: string): ReadonlyMap<string, ReleasedFiles> {
    const releases = new Map(tags.map((tag) => [tag, new Map<string, ReleasedFile>()]));
    let wanted: Wanted[] = tags.map((tag) => ({ tag, candidates: [entry] }));
    while (wanted.length > 0) {
      const imports: Import[] = [];
      for (const { tag, path, file } of this.#read(wanted)) {
        const files = releases.get(tag);
        if (!files || files.has(path)) continue;
        files.set(path, file);
        if (!SCRIPT_FILE.test(path)) continue;
        for (const specifier of this.#specifiersOf(file)) imports.push({ tag, importer: path, specifier });
      }
      wanted = this.#wantedBy(imports);
    }
    return releases;
  }

  #wantedBy(imports: readonly Import[]): Wanted[] {
    const relative = imports
      .filter(({ specifier }) => specifier.startsWith("."))
      .map(({ tag, importer, specifier }) => {
        const path = join(dirname(importer), specifier);
        return { tag, candidates: MODULE_ENDINGS.map((ending) => `${path}${ending}`) };
      });
    const exported = imports.flatMap(({ tag, specifier }) => {
      const [, name, subpath = ""] = WORKSPACE_SPECIFIER.exec(specifier) ?? [];
      if (!name || this.#sharedPackages.has(name)) return [];
      return [{ tag, folder: `packages/${name}`, subpath, candidates: [`packages/${name}/package.json`] }];
    });
    const manifests = this.#read(exported);
    const targets = exported.map(({ tag, folder, subpath }, index) => {
      const manifest = manifests[index]?.file.content.toString("utf8") ?? "";
      const target = packageSchema.parse(JSON.parse(manifest)).exports[`.${subpath}`];
      if (!target) throw new Error(`${folder} of ${tag} does not export .${subpath}.`);
      return { tag, candidates: [join(folder, target)] };
    });
    return [...relative, ...exported, ...targets];
  }

  #specifiersOf({ blob, content }: ReleasedFile): readonly string[] {
    const known = this.#specifiers.get(blob);
    if (known) return known;
    const specifiers = this.#scanner
      .scanImports(content.toString("utf8"))
      .filter((found) => found.kind !== "dynamic-import")
      .map((found) => found.path);
    this.#specifiers.set(blob, specifiers);
    return specifiers;
  }

  #read(wanted: readonly Wanted[]): { tag: string; path: string; file: ReleasedFile }[] {
    this.#findBlobs(wanted.flatMap(({ tag, candidates }) => candidates.map((path) => `${tag}:${path}`)));
    const found = wanted.map(({ tag, candidates }) => {
      for (const path of candidates) {
        const blob = this.#blobs.get(`${tag}:${path}`);
        if (blob) return { tag, path, blob };
      }
      throw new Error(`${tag} has no ${candidates[0]}.`);
    });
    this.#loadContents(found.map(({ blob }) => blob));
    return found.map(({ tag, path, blob }) => {
      const content = this.#contents.get(blob);
      if (!content) throw new Error(`Git did not send ${path} of ${tag}.`);
      return { tag, path, file: { blob, content } };
    });
  }

  #findBlobs(names: readonly string[]): void {
    const unknown = [...new Set(names)].filter((name) => !this.#blobs.has(name));
    if (unknown.length === 0) return;
    const lines = this.#git(["cat-file", "--batch-check"], unknown).toString("utf8").split("\n");
    for (const [index, name] of unknown.entries()) {
      const [, blob = null] = /^([0-9a-f]+) blob \d+$/u.exec(lines[index] ?? "") ?? [];
      this.#blobs.set(name, blob);
    }
  }

  #loadContents(blobs: readonly string[]): void {
    const missing = [...new Set(blobs)].filter((blob) => !this.#contents.has(blob));
    if (missing.length === 0) return;
    let output = this.#git(["cat-file", "--batch"], missing);
    for (const blob of missing) {
      const headerEnd = output.indexOf(NEWLINE);
      const [name, type, size] = output.subarray(0, headerEnd).toString("utf8").split(" ");
      if (name !== blob || type !== "blob") throw new Error(`Git could not read ${blob}.`);
      const contentEnd = headerEnd + 1 + Number(size);
      this.#contents.set(blob, output.subarray(headerEnd + 1, contentEnd));
      output = output.subarray(contentEnd + 1);
    }
  }

  #git(args: readonly string[], lines: readonly string[]): Buffer {
    return execFileSync("git", args, { cwd: this.#root, input: `${lines.join("\n")}\n`, maxBuffer: LARGEST_OUTPUT });
  }
}
