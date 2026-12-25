import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browserLauncher, fixtureOption } from "./browser-fixture";

const sites = fixtureOption("sites");
if (!sites) throw new Error("Missing --sites=<json file>.");
const name = fixtureOption("name") ?? "run";

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = await mkdtemp(join(tmpdir(), "openbot-bot-check-"));
const reportRoot = join(projectRoot, ".openbot-build/browser-bot-check-probe", name);
const reportPath = join(reportRoot, "report.json");
try {
  await rm(reportRoot, { recursive: true, force: true });
  await mkdir(reportRoot, { recursive: true });
  const runner = browserLauncher({ failure: (code, signal) => `Process failed (${code ?? signal}).` });
  const pagePreload = await runner.preload(reportRoot);
  const entry = await runner.entry("browser-bot-check-probe", reportRoot, true);
  const flags = [
    `--fixture-root=${buildRoot}`,
    `--page-preload=${pagePreload}`,
    `--report-path=${reportPath}`,
    `--sites=${resolve(sites)}`,
    `--source-sha=${fixtureOption("source-sha") ?? "unknown"}`,
    `--run-id=${randomUUID()}`,
  ];
  if (process.argv.includes("--server-gpu")) flags.push("--server-gpu");
  await runner.launch(entry, flags);
  process.stdout.write(`${JSON.stringify({ report: reportPath })}\n`);
} finally {
  await rm(buildRoot, { recursive: true, force: true });
}
