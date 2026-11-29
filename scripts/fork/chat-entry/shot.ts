/**
 * Fork (docs/fork/FEATURES.md #143): a screenshot of the chat-entry dev instance, optionally after a
 * script runs in the page.
 *
 *   bunx tsx scripts/fork/chat-entry/shot.ts <file.png> [--eval <expression>] [--open <agentId>]
 *     [--width 1600 --height 1000] [--zoom 1] [--dpr <factor>]
 */
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { connectChatEntryApp, openAgent, sendTo, setWindowSize, setZoom } from "./connect";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    eval: { type: "string" },
    open: { type: "string" },
    send: { type: "string" },
    to: { type: "string" },
    width: { type: "string" },
    height: { type: "string" },
    zoom: { type: "string" },
    dpr: { type: "string" },
    wait: { type: "string" },
    clip: { type: "string" },
  },
});
const app = await connectChatEntryApp(join(PROJECT_ROOT, ".openbot-build", "chat-entry", "state.json"));
const { page } = app;
if (values.width) await setWindowSize(app, Number(values.width), Number(values.height ?? "1000"));
if (values.zoom) await setZoom(app, Number(values.zoom));
if (values.dpr) {
  const session = await page.context().newCDPSession(page);
  const size = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
  await session.send("Emulation.setDeviceMetricsOverride", {
    width: size.width,
    height: size.height,
    deviceScaleFactor: Number(values.dpr),
    mobile: false,
  });
}
if (values.open) await openAgent(page, values.open);
if (values.send && values.to) {
  await sendTo(page, values.to, values.send);
}
if (values.wait) await page.waitForTimeout(Number(values.wait));
if (values.eval) process.stdout.write(`${JSON.stringify(await page.evaluate(values.eval), null, 1)}\n`);
const file = positionals[0];
if (file) {
  const clip = values.clip ? await page.locator(values.clip).first().boundingBox() : null;
  await page.screenshot({ path: file, ...(clip ? { clip } : {}) });
}
await app.close();
