import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { normalizePath, type Plugin } from "vite";

export const THIRD_PARTY_LICENSES_FILE = "THIRD-PARTY-LICENSES.txt";

const LICENSE_FILE = /^(?:licen[sc]e|copying|notice)/iu;
const INSTALLED_LIBRARY = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/u;
const VENDORED_LIBRARY = /^.*?\/vendor\/[^/]+(?=\/)/u;
const SEPARATOR = `\n\n${"=".repeat(80)}\n\n`;

export function thirdPartyLicenses(projectRoot: string): () => Plugin {
  const licenses = new Map<string, string>();
  return () => {
    let root = projectRoot;
    return {
      name: "openbot-third-party-licenses",
      apply: "build",
      configResolved(config) {
        root = config.root;
      },
      generateBundle(_options, bundle) {
        if (this.meta.watchMode) return;
        const folders = new Set<string>();
        for (const file of Object.values(bundle)) {
          const sources =
            file.type === "chunk" ? file.moduleIds : file.originalFileNames.map((name) => resolve(root, name));
          for (const source of sources) {
            const folder = libraryFolder(source);
            if (folder) folders.add(folder);
          }
        }
        const missing: string[] = [];
        for (const folder of folders) {
          const { name, title, text } = libraryLicense(projectRoot, folder);
          if (text) licenses.set(title, text);
          else missing.push(name);
        }
        if (missing.length > 0) {
          throw new Error(
            `These bundled libraries have no license file: ${missing.join(", ")}. Put the license text of each repository in ${copiedLicense(projectRoot, "<name>")}.`,
          );
        }
      },
      writeBundle() {
        if (this.meta.watchMode) return;
        const sections = [...licenses]
          .sort(([left], [right]) => left.localeCompare(right, "en"))
          .map(([title, text]) => `${title}\n\n${text}`);
        mkdirSync(resolve(projectRoot, "out"), { recursive: true });
        writeFileSync(
          resolve(projectRoot, "out", THIRD_PARTY_LICENSES_FILE),
          `OpenBot includes these libraries.${SEPARATOR}${sections.join(SEPARATOR)}\n`,
        );
      },
    };
  };
}

function libraryFolder(source: string): string | null {
  const path = normalizePath(source.replace(/^\0/u, "").replace(/\?.*$/u, ""));
  return (INSTALLED_LIBRARY.exec(path) ?? VENDORED_LIBRARY.exec(path))?.[0] ?? null;
}

function libraryLicense(projectRoot: string, folder: string): { name: string; title: string; text: string } {
  const { name, title } = libraryTitle(folder);
  const copied = copiedLicense(projectRoot, name);
  const files = readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LICENSE_FILE.test(entry.name))
    .map((entry) => resolve(folder, entry.name))
    .sort();
  if (files.length === 0 && existsSync(copied)) files.push(copied);
  return {
    name,
    title,
    text: files.map((file) => readFileSync(file, "utf8").trim()).join("\n\n"),
  };
}

function libraryTitle(folder: string): { name: string; title: string } {
  const manifestPath = resolve(folder, "package.json");
  if (!existsSync(manifestPath)) return { name: basename(folder), title: basename(folder) };
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (!isDynamicRecord(manifest) || !isString(manifest.name)) throw new Error(`${folder} has no package name.`);
  const license = isString(manifest.license) ? ` (${manifest.license})` : "";
  return { name: manifest.name, title: `${manifest.name} ${String(manifest.version)}${license}` };
}

function copiedLicense(projectRoot: string, name: string): string {
  return resolve(projectRoot, "build/licenses", `${name.replaceAll("/", "-")}-LICENSE`);
}
