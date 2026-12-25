import assert from "node:assert/strict";
import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  assertSupportedAttachmentName,
  isOpenableAttachmentName,
  isSupportedAttachmentNameFor,
  supportedAttachmentExtensions,
} from "@openbot/contracts/attachment-files";
import { Effect } from "effect";
import { unzipSync, zipSync } from "fflate";
import { digest, runAttachmentCase } from "./attachment-e2e-fixture";

await runAttachmentCase("zip", async ({ files, sources }) => {
  const archive = zipSync({
    "notes.txt": new TextEncoder().encode("hello"),
    "data/rows.csv": new Uint8Array([1, 2]),
  });

  const userZip = join(sources, "input.zip");
  await writeFile(userZip, archive);
  const drafts = await Effect.runPromise(files.prepareDrafts([userZip], []));
  const sent = await Effect.runPromise(
    files.commitMessageTransfer(
      "zip-transfer",
      { kind: "user" },
      ["recipient"],
      "zip-message",
      new Date().toISOString(),
      drafts.map((draft) => draft.path),
    ),
  );
  const [inbound] = sent;
  assert.ok(inbound);
  assert.equal(inbound.kind, "file");
  assert.equal(inbound.mimeType, "application/zip");
  assert.equal(inbound.previewKind, "none");
  assert.equal(inbound.sha256, digest(archive));
  assert.deepEqual(Object.keys(unzipSync(await readFile(inbound.path))).sort(), ["data/rows.csv", "notes.txt"]);

  const uploaderTypes = ["image/png", "text/plain", "application/x-zip-compressed", ""];
  const uploaded = await Effect.runPromise(
    files.prepareDrafts(
      [],
      uploaderTypes.map((mimeType, index) => ({ name: `upload-${index}.zip`, mimeType, bytes: archive })),
    ),
  );
  for (const draft of uploaded) {
    assert.equal(draft.kind, "file");
    assert.equal(draft.mimeType, "application/zip");
    assert.equal(draft.previewKind, "none");
  }

  const agentZip = join(sources, "output.zip");
  await writeFile(agentZip, archive);
  const handle = await open(agentZip, "r");
  const generated = await Effect.runPromise(
    files.stageGenerated({ sources: [{ path: agentZip, handle }], ownerAgentId: "agent" }),
  ).finally(() => handle.close());
  const [outbound] = generated;
  assert.ok(outbound);
  assert.equal(outbound.name, "output.zip");
  assert.equal(outbound.mimeType, "application/zip");
  assert.equal(outbound.previewKind, "none");
  assert.deepEqual(await readFile(outbound.path), Buffer.from(archive));

  assert.equal(isOpenableAttachmentName("output.zip"), false);
  assert.doesNotThrow(() => assertSupportedAttachmentName("output.zip"));
  const oldHost = { eml: true, media: true, zip: false, mp4: true, svg: true, anyFile: false };
  assert.equal(supportedAttachmentExtensions(oldHost).includes("zip"), false);
  assert.equal(isSupportedAttachmentNameFor("input.zip", oldHost), false);
  assert.equal(isSupportedAttachmentNameFor("input.zip", { ...oldHost, zip: true }), true);

  return {
    status: "pass",
    inbound: {
      name: inbound.name,
      mimeType: inbound.mimeType,
      previewKind: inbound.previewKind,
      sha256: inbound.sha256,
    },
    uploads: uploaderTypes.map((sent, index) => ({ sent, stored: uploaded[index]?.mimeType })),
    outbound: { name: outbound.name, mimeType: outbound.mimeType, previewKind: outbound.previewKind },
  };
});
