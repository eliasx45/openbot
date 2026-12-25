import assert from "node:assert/strict";
import { join } from "node:path";
import { checkArgument, checkWorktreeApp } from "./worktree-app-check";

const results: string[] = [];
await checkWorktreeApp("file-preview-e2e", { results }, async (page, out) => {
  const sample = checkArgument("file");
  const text = checkArgument("rendered-text");
  assert(sample && text, "Specify --file and --rendered-text.");
  const main = page.getByRole("main", { name: "Conversation" });
  const preview = page.getByRole("complementary", { exact: true, name: "File preview" });
  const previewTitle = preview.getByRole("heading", { exact: true, name: sample });
  const iframe = preview.locator("iframe");
  const close = preview.getByRole("button", { exact: true, name: "Close file preview" });
  const toggle = preview.getByRole("button", { exact: true, name: "Show HTML source" });
  const frame = iframe.contentFrame();
  const rendered = frame.getByText(text, { exact: true });
  const addresses = new Set<string>();
  async function show() {
    await main.getByRole("button", { exact: true, name: `Open workspace file ${sample}` }).click();
    await previewTitle.waitFor();
    await rendered.waitFor();
    const url = await iframe.getAttribute("src");
    assert.ok(url);
    assert(url.startsWith("openbot-visual://preview/") && !addresses.has(url));
    addresses.add(url);
    return url;
  }
  const first = await show();
  const body = frame.locator("body");
  const sandbox = await body.evaluate(() => [window.origin, typeof window.openbot, typeof require]);
  assert.deepEqual(sandbox, ["null", "undefined", "undefined"]);
  results.push("The preview has an opaque origin. It has no application or Node access.");
  const storage = await body.evaluate(() => {
    const key = "test-preview-storage";
    const count = localStorage.length;
    try {
      sessionStorage.setItem(key, "tab");
      localStorage.setItem(key, "local");
      return [localStorage.getItem(key), sessionStorage.getItem(key), localStorage.length - count];
    } finally {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
  });
  assert.deepEqual(storage, ["local", "tab", 1]);
  results.push("The preview can use both storage areas.");
  await toggle.click();
  await iframe.waitFor({ state: "detached" });
  assert.match(await preview.innerText(), /<script>/u);
  await toggle.click();
  await rendered.waitFor();
  assert.equal(await iframe.getAttribute("src"), first);
  results.push("The source view keeps the address.");
  const heading = main.getByRole("heading", { level: 1 });
  const original = await heading.innerText();
  const agents = page.getByRole("navigation", { name: "Chat list" }).getByRole("button");
  await agents.filter({ hasNotText: original }).first().click();
  await preview.waitFor({ state: "detached" });
  await agents.filter({ hasText: original }).click();
  await main.getByRole("heading", { name: original, level: 1, exact: true }).waitFor();
  assert.equal(await preview.count(), 0);
  await show();
  results.push("A change of agent clears the preview address.");
  await close.click();
  await preview.waitFor({ state: "detached" });
  await show();
  assert.equal(addresses.size, 3);
  results.push("Opening a closed preview gives it a new address.");
  await preview.screenshot({ path: join(out, "preview.png") });
  await close.click();
  await preview.waitFor({ state: "detached" });
});
