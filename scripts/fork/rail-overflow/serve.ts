// Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): keeps one invisible test copy
// of the app open (smoke seed, fake data, OPENBOT_TEST_INVISIBLE=1) for trying the rail by hand through
// CDP. Writes its CDP port to <PERF_ROOT>/rail-overflow.json and stops on SIGINT or SIGTERM.
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-perf-rail-overflow bun scripts/fork/rail-overflow/serve.ts
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchPerfApp } from "../perf/launch";
import { PERF_ROOT } from "../perf/paths";
import { restoreTemplate } from "../perf/seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "../perf/warmup";

const STATE = join(PERF_ROOT, "rail-overflow.json");
useIsolatedRegistry();
if (!process.argv.includes("--keep")) restoreTemplate("smoke");
const app = await launchPerfApp({ authApiUrl: "http://127.0.0.1:9", logPath: join(PERF_ROOT, "logs", "serve.log") });
const stop = async () => {
  rmSync(STATE, { force: true });
  await app.stop();
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
await waitForWorkspace(app.page);
await dismissWhatsNew(app.page);
await dismissPromotions(app.page);
writeFileSync(STATE, `${JSON.stringify({ pid: app.pid, cdp: app.cdpPort, inspector: app.inspectorPort })}\n`);
process.stdout.write(`ready ${STATE}\n`);
for (;;) await new Promise((done) => setTimeout(done, 60_000));
