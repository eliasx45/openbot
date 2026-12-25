import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { rmSync, truncateSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Locator } from "playwright-core";
import { checkWorktreeApp } from "./worktree-app-check";

function hash(bytes: number[]) {
  return createHash("sha256").update(Buffer.from(bytes)).digest("hex");
}

async function caretAtEnd(editor: Locator) {
  await editor.focus();
  await editor.evaluate((host) => {
    host.ownerDocument.getSelection()?.collapse(host, host.childNodes.length);
  });
}

async function layout(editor: Locator) {
  return editor.evaluate((host) => {
    const draft = host.cloneNode(true);
    if (!(draft instanceof HTMLElement)) throw new Error("Missing draft.");
    for (const token of draft.querySelectorAll<HTMLElement>("[data-attachment-reference-id]")) {
      token.replaceWith(`[${token.dataset.attachmentReferenceName}]`);
    }
    return draft.textContent ?? "";
  });
}

async function copy(editor: Locator) {
  await editor.selectText();
  return editor.evaluate((host) => {
    const clipboardData = new DataTransfer();
    const event = new ClipboardEvent("copy", { cancelable: true, clipboardData, bubbles: true });
    host.dispatchEvent(event);
    const contents: Record<string, string> = {};
    for (const type of clipboardData.types) contents[type] = clipboardData.getData(type);
    return contents;
  });
}

async function paste(editor: Locator, payload: { text?: Record<string, string>; files?: number[][] }) {
  await editor.focus();
  await editor.evaluate((host, content) => {
    const clipboardData = new DataTransfer();
    for (const [mime, text] of Object.entries(content.text ?? {})) clipboardData.setData(mime, text);
    for (const bytes of content.files ?? []) {
      const file = new File([Uint8Array.from(bytes)], "image.png", { type: "image/png" });
      clipboardData.items.add(file);
    }
    host.dispatchEvent(new ClipboardEvent("paste", { cancelable: true, clipboardData, bubbles: true }));
  }, payload);
  await editor.and(editor.page().locator('[contenteditable="true"]')).waitFor();
}

function pasteCopy(editor: Locator, text: Record<string, string>) {
  return paste(editor, { text });
}

function pasteImages(editor: Locator, files: number[][]) {
  return paste(editor, { files });
}

async function images(editor: Locator) {
  return editor.locator("[data-attachment-reference-id]").evaluateAll(async (refs) => {
    const attachments = [];
    for (const ref of refs) {
      const id = ref.getAttribute("data-attachment-reference-id");
      const img = ref.querySelector("img");
      if (!id || !img) throw new Error("An attachment has no preview or ID.");
      await img.decode();
      const response = await fetch(img.src);
      if (!response.ok) throw new Error("The preview file is missing.");
      attachments.push({ id, bytes: [...new Uint8Array(await response.arrayBuffer())] });
    }
    return attachments;
  });
}

const results: string[] = [];
await checkWorktreeApp("composer-attachments-e2e", { results }, async (page, out) => {
  const capture = (name: string) => page.screenshot({ path: resolve(out, `${name}.png`) });
  const sample = (color: string) =>
    page.evaluate((fill) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 4;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas is unavailable.");
      context.fillStyle = fill;
      context.fillRect(0, 0, 4, 4);
      return Array.from(atob(canvas.toDataURL().split(",")[1] ?? ""), (byte) => byte.charCodeAt(0));
    }, color);
  const png = await sample("steelblue");
  const png2 = await sample("tomato");
  assert.notEqual(hash(png), hash(png2));

  async function openAgent(name: string) {
    const chats = page.getByRole("navigation", { name: "Chat list", exact: true });
    const row = chats.getByRole("button", { name: new RegExp(`^${name},`, "u") });
    await row.click();
    const field = page.getByRole("textbox", { name: `Message ${name}`, exact: true });
    await field.waitFor();
    return field;
  }

  async function waitCount(editor: Locator, count: number) {
    const refs = editor.locator("[data-attachment-reference-id]");
    await refs.nth(count - 1).waitFor();
    assert.equal(await refs.count(), count);
  }

  async function assertImages(editor: Locator, bytes: number[][]) {
    await waitCount(editor, bytes.length);
    const items = await images(editor);
    const unique = new Set(items.map(({ id }) => id));
    assert.equal(unique.size, bytes.length);
    assert.deepEqual(
      items.map((item) => hash(item.bytes)),
      bytes.map(hash),
    );
    return unique;
  }
  async function removeImages(editor: Locator, name = "image.png"): Promise<void> {
    const reference = editor.getByRole("button", { name: `Open attached file ${name}`, exact: true });
    while (await reference.count()) {
      const count = await reference.count();
      await reference.first().press("Delete");
      await page.waitForFunction(
        ({ expected, name }) =>
          Array.from(
            document.querySelectorAll<HTMLElement>(".composer-editor-surface [data-attachment-reference-id]"),
          ).filter((node) => node.dataset.attachmentReferenceName === name).length === expected,
        { expected: count - 1, name },
      );
    }
    const remove = page.getByRole("button", { name: `Remove ${name}`, exact: true });
    for (let count = await remove.count(); count > 0; count = await remove.count()) {
      await remove.first().click();
      await remove.nth(count - 1).waitFor({ state: "detached" });
    }
  }

  async function clearTestDraft(editor: Locator) {
    for (const filename of ["image.png", "pasted-text.txt", "picked.png"]) await removeImages(editor, filename);
    await editor.fill("");
  }

  async function freshDraft(name: string) {
    const editor = await openAgent(name);
    await clearTestDraft(editor);
    return editor;
  }

  const source = await freshDraft("Chief");
  const draft = "Before  after";
  await source.fill(draft);
  const textCopy = await copy(source);
  assert.equal(textCopy["text/plain"], "Before  after");
  assert.ok(textCopy["text/html"]?.includes("Before"));
  assert.ok(!/style=|class=|data-openbot-composer-fragment/u.test(textCopy["text/html"] ?? ""));
  results.push("A selection without attachments copies its text without the app styles.");

  await source.evaluate((editor) => {
    const node = editor.firstChild;
    if (!node) throw new Error("The source editor is empty.");
    editor.ownerDocument.getSelection()?.collapse(node, 7);
  });
  const release = await source.evaluateHandle((element, bytes) => {
    const file = new File([new Uint8Array(bytes)], "image.png", { type: "image/png" });
    const gate = Promise.withResolvers<void>();
    file.arrayBuffer = async () => {
      await gate.promise;
      return Blob.prototype.arrayBuffer.call(file);
    };
    const clipboard = new DataTransfer();
    clipboard.items.add(file);
    element.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }));
    return () => gate.resolve();
  }, png);
  try {
    const preview = page.getByRole("img", { name: "image.png", exact: true });
    await preview.evaluate((image: HTMLImageElement) => image.decode());
    assert.equal(await layout(source), "Before  after");
    results.push("The pasted image is visible before the file upload can read its bytes.");
  } finally {
    await release.evaluate((resume) => resume());
    await release.dispose();
  }

  await waitCount(source, 1);
  await source.press("x");
  const firstLayout = "Before [image.png]x after";
  assert.equal(await layout(source), firstLayout);
  assert.equal((await copy(source))["text/plain"], "Before image.pngx after");
  await assertImages(source, [png]);
  results.push("The caret and text selection survive the image import.");

  await caretAtEnd(source);
  await pasteImages(source, [png2]);
  const pair = [png, png2];
  const sourceIds = await assertImages(source, pair);
  const expected = `${firstLayout}[image.png]`;
  assert.equal(await layout(source), expected);
  const payload = await copy(source);
  assert.equal(payload["text/plain"], expected.replaceAll("[image.png]", "image.png"));
  assert.match(payload["text/html"] ?? "", /data-openbot-composer-fragment/u);
  results.push("Files with the same name have different contents and IDs.");
  await capture("source");
  await clearTestDraft(source);
  const destination = await freshDraft("Builder");
  await pasteCopy(destination, payload);
  const received = await assertImages(destination, pair);
  for (const id of received) assert(!sourceIds.has(id));
  assert.equal(await layout(destination), expected);
  results.push("The files remain available after the source draft is empty.");
  const again = await copy(destination);
  assert.equal(again["text/plain"], payload["text/plain"]);
  await caretAtEnd(destination);
  await pasteCopy(destination, again);
  await assertImages(destination, [...pair, ...pair]);
  results.push("Pasting the same files twice gives four IDs.");
  const beforeInvalid = (await copy(destination))["text/plain"];
  const file = resolve(out, "path-only.txt");
  writeFileSync(file, "This file must stay on disk.");
  const invalid = [{ paths: [file], data: [] }, [{ path: file, name: "path-only.txt", mimeType: "text/plain" }]];
  for (const payload of invalid) {
    const message = await page.evaluate(
      `window.openbot.agent.importAttachmentData(${JSON.stringify(payload)}, "local").then(() => null, (failure) => failure.message)`,
    );
    assert(typeof message === "string" && message.includes("Invalid attachment data."));
  }

  assert.equal(beforeInvalid, (await copy(destination))["text/plain"]);
  results.push("The import endpoint refused a file path in place of attachment bytes.");
  await capture("destination");
  const picked = await sample("gold");
  const pickedPath = resolve(out, "picked.png");
  writeFileSync(pickedPath, new Uint8Array(picked));
  await freshDraft("Chief");
  await source.fill("See the file");
  const add = page.getByRole("button", { name: "Add to prompt", exact: true });
  assert.equal(await page.getByRole("button", { name: "Attach files", exact: true }).count(), 0);
  await add.hover();
  await page.getByRole("tooltip").getByText("Attach files and more", { exact: true }).waitFor();
  await capture("add-tooltip");
  await add.click();
  const attachItem = page.getByRole("menuitem", { name: "Attach files", exact: true });
  await attachItem.waitFor();
  await page.getByRole("tooltip").waitFor({ state: "detached" });
  await capture("add-menu");
  const chooserOpened = page.waitForEvent("filechooser");
  await attachItem.click();
  const chooser = await chooserOpened;
  await attachItem.waitFor({ state: "detached" });
  await chooser.setFiles(pickedPath);
  results.push("The + button has a tooltip, and Attach files in its menu opens the file picker.");
  const removePicked = page.getByRole("button", { name: "Remove picked.png", exact: true });
  await page.getByRole("button", { name: "Preview picked.png", exact: true }).waitFor();
  const pickedCopy = await copy(source);
  await removePicked.click();
  await removePicked.waitFor({ state: "detached" });
  await source.fill("");
  const pickedTarget = await freshDraft("Launch");
  await pasteCopy(pickedTarget, pickedCopy);
  await assertImages(pickedTarget, [picked]);
  await removeImages(pickedTarget, "picked.png");
  await pickedTarget.fill("");
  results.push("A copied file from disk survives its removal from the source draft.");

  const refusedPath = resolve(out, "too-large.mov");
  writeFileSync(refusedPath, "");
  truncateSync(refusedPath, 101 * 1024 * 1024);
  const refusedDraft = await freshDraft("Chief");
  await refusedDraft.fill("Look at my video");
  const picker = await page.context().newCDPSession(page);
  const { result: pickerInput } = await picker.send("Runtime.evaluate", {
    expression: 'document.querySelector("input[data-openbot-attachment-picker]")',
  });
  assert(pickerInput.objectId);
  await picker.send("DOM.setFileInputFiles", { files: [refusedPath], objectId: pickerInput.objectId });
  await page.getByText("too-large.mov is larger than the 100 MB limit.", { exact: true }).waitFor();
  const sendButton = page.getByRole("button", { name: "Send message", exact: true });
  assert.equal(await sendButton.isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Retry too-large.mov", exact: true }).count(), 0);
  await capture("refused-file");
  await page.getByRole("button", { name: "Remove too-large.mov", exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector<HTMLButtonElement>('button[aria-label="Send message"]')?.disabled === false,
  );
  await refusedDraft.fill("");
  rmSync(refusedPath);
  results.push("A file over 100 MB shows its reason and holds Send until it is removed.");
  await openAgent("Builder");

  const combined = await layout(destination);
  for (const shortcut of ["ControlOrMeta+a", "ControlOrMeta+c"]) await destination.press(shortcut);
  const nativeTarget = await freshDraft("Research");
  await nativeTarget.press("ControlOrMeta+v");
  await assertImages(nativeTarget, [...pair, ...pair]);
  assert.equal(combined, await layout(nativeTarget));
  results.push("The system clipboard keeps text, order and bytes.");
  await capture("native-clipboard");
  await removeImages(nativeTarget);
  await nativeTarget.fill("");

  const longText = `Ünïcödé 😀\ttab\r\nCRLF line\n  indented  \n${"log line 0123456789\n".repeat(300)}`;
  const longTarget = await freshDraft("Chief");
  await longTarget.fill("Draft text ");
  await caretAtEnd(longTarget);
  await pasteCopy(longTarget, { "text/plain": "short paste" });
  assert.equal(await layout(longTarget), "Draft text short paste");
  results.push("A short text paste stays in the message.");
  await caretAtEnd(longTarget);
  await pasteCopy(longTarget, { "text/plain": longText });
  await waitCount(longTarget, 1);
  assert.equal(await layout(longTarget), "Draft text short paste[pasted-text.txt]");
  const stored = await longTarget.evaluate(async (element) => {
    const id = element.querySelector<HTMLElement>("[data-attachment-reference-id]")?.dataset.attachmentReferenceId;
    const response = await fetch(`openbot-attachment://file/${id}`);
    return { type: response.headers.get("content-type"), text: await response.text() };
  });
  assert.equal(stored.text, longText);
  assert.match(stored.type ?? "", /^text\/plain/u);
  results.push("A long text paste keeps the draft text and stores all its text as pasted-text.txt.");
  await capture("long-paste");

  await caretAtEnd(longTarget);
  await pasteImages(
    longTarget,
    Array.from({ length: 9 }, (_, index) => [...png, index]),
  );
  await waitCount(longTarget, 10);
  await caretAtEnd(longTarget);
  await pasteCopy(longTarget, { "text/plain": longText });
  await page.getByText("You can attach at most 10 files.", { exact: true }).waitFor();
  assert.ok((await layout(longTarget)).endsWith(longText.replace(/\r\n?/gu, "\n")));
  results.push("At the attachment limit, a long text paste shows the error and keeps the text in the message.");
  await capture("long-paste-limit");
  await clearTestDraft(longTarget);
});
