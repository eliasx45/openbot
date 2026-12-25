import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { redactText } from "@openbot/logging";
import { Effect } from "effect";
import { AttachmentFiles } from "../src/backend/attachment-files";

const labels = {
  "any-file": "Any file",
  mp4: "MP4",
  svg: "SVG",
  zip: "ZIP",
};
const project = resolve(import.meta.dirname, "..");

export function digest(data: Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

interface TestProfile {
  files: AttachmentFiles;
  sources: string;
}

export async function runAttachmentCase<Report extends { status: string }>(
  kind: keyof typeof labels,
  exercise: (profile: TestProfile) => Promise<Report>,
) {
  const title = `${labels[kind]} attachment E2E`;
  const name = `${kind}-attachment`;
  const target = join(project, ".openbot-build", `${name}-e2e`);
  const path = join(target, "report.json");
  const save = (data: (Report & { head: string }) | { status: "fail"; error: string }) =>
    writeFile(path, JSON.stringify(data, null, 2).concat("\n"));
  async function run(root: string) {
    const sources = join(root, "sources");
    try {
      const files = new AttachmentFiles({ sharedRoot: join(root, "shared"), userDataPath: join(root, "user-data") });
      await Effect.runPromise(files.initialize());
      await mkdir(sources, { recursive: true });
      return await exercise({ files, sources });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  }
  await mkdir(target, { recursive: true });
  let root: string | undefined;
  try {
    root = await mkdtemp(join(tmpdir(), `openbot-${name}-`));
    const data = await run(root);
    const revision = await promisify(execFile)("git", ["rev-parse", "HEAD"], { cwd: project, encoding: "utf8" });
    await save({ ...data, head: revision.stdout.trim() });
    process.stdout.write(`${title} passed. Report: ${path}\n`);
  } catch (reason) {
    const message = redactText(reason instanceof Error ? reason.message : String(reason));
    const error = root ? message.replaceAll(root, "[private-root]") : message;
    process.exitCode = 1;
    await save({ status: "fail", error });
    process.stderr.write(`${title} failed: ${error}\n`);
  }
}
