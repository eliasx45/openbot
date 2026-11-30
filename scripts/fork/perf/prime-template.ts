// Fork perf harness: opens the seed once in this worktree's build and saves the result as the template.
// A build newer than the seed migrates the database and shows "What's new" on its first start; a primed
// template starts every run the way Elias's app starts (already migrated, version seen).
//
//   mkdir -p <root>/templates && cp -c -R ~/Library/Caches/openbot-perf-harness/{templates/1x-v1,tools} …
//   OPENBOT_PERF_ROOT=<root> bun scripts/fork/perf/prime-template.ts --scale=1x
//   OPENBOT_PERF_ROOT=<root> bun scripts/fork/perf/run.ts --label after --no-build
//
// Use a separate OPENBOT_PERF_ROOT (an APFS clone of templates/<scale>-v1 and tools/), so an older build keeps
// the original. In a copied root the seed's attachment paths point into the original root, so pictures show as
// unavailable there: compare runs made on the same root.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { writePerfFakeCodex } from "./fake-codex";
import { launchPerfApp } from "./launch";
import { acquireHarnessLock, PERF_ROOT, templateRoot } from "./paths";
import { MANIFEST_FILE, parseScale, restoreTemplate, saveProfile } from "./seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "./warmup";

const logger = createOpenBotLogger("perf-prime", (line) => process.stderr.write(`${line}\n`), "info");
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function prime(): Promise<void> {
  useIsolatedRegistry();
  const scale = parseScale(process.argv.find((arg) => arg.startsWith("--scale="))?.slice(8));
  const template = templateRoot(scale);
  const manifest = readFileSync(join(template, MANIFEST_FILE), "utf8");
  restoreTemplate(scale);
  const codex = await writePerfFakeCodex(join(PERF_ROOT, "work", "prime", "fake-codex"));
  const app = await launchPerfApp({
    authApiUrl: "http://127.0.0.1:9",
    environment: codex.environment,
    logPath: join(PERF_ROOT, "logs", "prime.log"),
  });
  try {
    await waitForWorkspace(app.page);
    // "What's new" opens a while after the workspace: wait for it for up to 45 s.
    const dialog = app.page.getByRole("dialog");
    const deadline = Date.now() + 45_000;
    let dismissed = false;
    while (Date.now() < deadline) {
      if (
        await dialog
          .first()
          .isVisible()
          .catch(() => false)
      ) {
        await dismissWhatsNew(app.page);
        dismissed = !(await dialog
          .first()
          .isVisible()
          .catch(() => false));
        if (dismissed) break;
      }
      await wait(500);
    }
    logger.info(dismissed ? "What's new dismissed" : "no What's new dialog showed");
    await dismissPromotions(app.page);
    await wait(10_000);
  } finally {
    await app.stop();
  }
  saveProfile(template);
  writeFileSync(join(template, MANIFEST_FILE), manifest);
  logger.info(`primed template saved: ${template}`);
}

if (import.meta.main) {
  const release = acquireHarnessLock("prime-template.ts");
  try {
    await prime();
  } finally {
    release();
  }
  process.exit(0);
}
