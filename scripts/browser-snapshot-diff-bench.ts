import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { browserLauncher, sourceRevision } from "./browser-fixture";

const PROCESS_GUARD_MS = 180_000;

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const label = process.argv.find((item) => item.startsWith("--label="))?.slice("--label=".length) ?? "after";
if (!/^[a-z0-9-]+$/u.test(label)) throw new Error("--label takes lowercase letters, digits and hyphens.");
const outputRoot = join(projectRoot, ".openbot-build/browser-snapshot-diff");
const reportPath = join(outputRoot, `${label}.json`);
const buildRoot = await mkdtemp(join(tmpdir(), "openbot-snapshot-diff-"));
const runId = randomUUID();

try {
  await mkdir(outputRoot, { recursive: true });
  const runner = browserLauncher({
    timeoutMs: PROCESS_GUARD_MS,
    failure: (code, signal, command) => `${command} failed (${code ?? signal}).`,
  });
  const entry = await runner.entry("browser-snapshot-diff", outputRoot, true);
  const sourceSha = await sourceRevision("git failed.");
  await runner.launch(entry, [
    `--fixture-root=${buildRoot}`,
    `--report-path=${reportPath}`,
    `--source-sha=${sourceSha}`,
    `--run-id=${runId}`,
    `--label=${label}`,
  ]);
  const report = z
    .object({
      status: z.literal("passed"),
      runId: z.literal(runId),
      summary: z.object({
        steps: z.number().int().min(25),
        firstSnapshot: z.object({ bytes: z.number(), tokens: z.number() }),
        repeatSnapshots: z.object({ count: z.number(), medianBytes: z.number(), medianTokens: z.number() }),
        total: z.object({ bytes: z.number(), tokens: z.number() }),
      }),
    })
    .parse(JSON.parse(await readFile(reportPath, "utf8")));
  process.stdout.write(`${JSON.stringify({ status: report.status, report: reportPath, ...report.summary })}\n`);
} finally {
  await rm(buildRoot, { recursive: true, force: true });
}
