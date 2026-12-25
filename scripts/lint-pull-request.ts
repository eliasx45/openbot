import { existsSync, realpathSync } from "node:fs";
import { join, matchesGlob, resolve } from "node:path";
import { ImportGraph } from "./import-graph";
import { gitPaths, readSourceFiles } from "./source-files";
import { runCommand } from "./with-work-slot";

const ROOT = realpathSync(resolve(import.meta.dirname, ".."));
const LINTED_CODE = /^(?!.*\/vendor\/|\.agents\/|tools\/(biome|ui-foundation)\/).+\.[cm]?[jt]sx?$/u;
const FULL_LINT_INPUTS = [
  "**/biome.json",
  "biome.full.json",
  "**/bun.lock",
  "**/tsconfig*.json",
  "**/.gitignore",
  "patches/**",
  "tools/biome/**",
  "tools/ui-foundation/**",
  ".github/workflows/ci.yml",
  "scripts/lint-pull-request.ts",
  "scripts/import-graph.ts",
];

function canImport(graph: ImportGraph, file: string, changed: ReadonlySet<string>): boolean {
  try {
    return graph.importsWithTypesOf(file).some((path) => changed.has(path));
  } catch {
    return true;
  }
}

function changedFilesAndImporters(changed: ReadonlySet<string>): string[] {
  const sources = readSourceFiles(ROOT);
  const deleted = new Set([...changed].filter((path) => !existsSync(join(ROOT, path))));
  const graph = new ImportGraph({ ...sources, deleted });
  const code = [...sources.blobs.keys()].filter((file) => LINTED_CODE.test(file));
  const importers = code.filter((file) => canImport(graph, file, changed));
  return [...new Set([...changed, ...importers])].filter((path) => !deleted.has(path));
}

function lint(paths: readonly string[]): Promise<number> {
  return runCommand(join(ROOT, "node_modules/.bin/biome"), [
    "check",
    "--config-path=biome.full.json",
    "--max-diagnostics=none",
    "--files-ignore-unknown=true",
    "--no-errors-on-unmatched",
    ...paths,
  ]);
}

const changed = new Set(gitPaths(ROOT, "diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"));
const fullLintInputs = [...changed].filter((path) => FULL_LINT_INPUTS.some((glob) => matchesGlob(path, glob)));
if (fullLintInputs.length > 0) {
  process.stdout.write(`Linting every file, because of ${fullLintInputs.join(", ")}.\n`);
  process.exitCode = await lint(["."]);
} else {
  const paths = changedFilesAndImporters(changed);
  process.stdout.write(
    `Linting ${paths.length} files: ${changed.size} changed files and the files that import them.\n`,
  );
  process.exitCode = paths.length === 0 ? 0 : await lint(paths);
}
