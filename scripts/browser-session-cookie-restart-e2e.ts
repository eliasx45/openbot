import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { browserLauncher, sourceRevision } from "./browser-fixture";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = await mkdtemp(join(tmpdir(), "openbot-session-cookie-restart-"));
const reportPath = join(projectRoot, ".openbot-build/browser-session-cookie-restart-e2e/report.json");
const runId = randomUUID();
try {
  await mkdir(dirname(reportPath), { recursive: true });
  await rm(reportPath, { force: true });
  const runner = browserLauncher({
    timeoutMs: 120_000,
    failure: (code, signal) => `Session cookie restart fixture failed (${code ?? signal}). See ${reportPath}.`,
  });
  const entry = await runner.entry("browser-session-cookie-restart", buildRoot);
  const sourceSha = await sourceRevision("Unable to read the source SHA.");
  const fixtureRoot = join(buildRoot, "fixture");
  const shared = [
    `--fixture-root=${fixtureRoot}`,
    `--report-path=${reportPath}`,
    `--source-sha=${sourceSha}`,
    `--run-id=${runId}`,
  ];
  for (const stage of ["sign-in", "after-restart"]) {
    await runner.launch(entry, [...shared, `--stage=${stage}`]);
  }
  const report = z
    .object({
      status: z.literal("passed"),
      cases: z.array(z.string()).length(13),
      runId: z.literal(runId),
      sourceSha: z.literal(sourceSha),
    })
    .parse(JSON.parse(await readFile(reportPath, "utf8")));
  process.stdout.write(
    `${JSON.stringify({ status: report.status, cases: report.cases.length, report: reportPath })}\n`,
  );
} finally {
  await rm(buildRoot, { recursive: true, force: true });
}
