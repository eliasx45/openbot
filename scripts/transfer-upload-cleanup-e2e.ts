import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { unzipSync, zipSync } from "fflate";
import {
  decodeTransferManifest,
  INSTANCE_TRANSFER_FORMAT,
  INSTANCE_TRANSFER_MANIFEST,
  INSTANCE_TRANSFER_VERSION,
} from "../src/main/instance-transfer-manifest";
import { emptyInstanceTransferService as service } from "./instance-transfer-e2e-fixture";

const run = Effect.runPromise;
const exportInput = { includeSettings: false, includeFiles: false, agentIds: [] };
const emptySettings = { customAgents: [], mcpServers: [], routineFlows: [], sidebarSections: [], customProviders: [] };
const metadata = {
  source: { appVersion: "e2e", exportedAt: new Date(0).toISOString() },
  shared: null,
  settings: emptySettings,
  agents: [],
  signedIn: [],
  version: INSTANCE_TRANSFER_VERSION,
  format: INSTANCE_TRANSFER_FORMAT,
};
const bytes = zipSync({ [INSTANCE_TRANSFER_MANIFEST]: new TextEncoder().encode(JSON.stringify(metadata)) });
const sha256 = createHash("sha256").update(bytes).digest("hex");
const fileInfo = { sha256, size: bytes.byteLength };
const body = async () => bytes;
const selection = (token: string) => ({ keys: [], includeSettings: false, token });

function names(path: string) {
  return readdir(path).then((entries) => entries.sort());
}

async function verifyArchives(directory: string, count: number) {
  const paths = await names(directory);
  assert.equal(paths.length, count);
  for (const entry of paths) {
    const data = await readFile(join(directory, entry));
    const payload = unzipSync(data)[INSTANCE_TRANSFER_MANIFEST];
    assert(payload);
    const file = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload));
    assert(isDynamicRecord(file) && isDynamicRecord(file.source));
    assert.equal(file.format, metadata.format);
    assert.equal(file.version, metadata.version);
    assert.equal(file.source.appVersion, metadata.source.appVersion);
    assert(typeof file.source.exportedAt === "string" && Number.isFinite(Date.parse(file.source.exportedAt)));
    assert.deepEqual(file.agents, []);
    assert.deepEqual(file.signedIn, []);
    assert.equal(file.shared, null);
    if (file.settings !== null) {
      assert(isDynamicRecord(file.settings));
      for (const key of Object.keys(emptySettings)) assert.deepEqual(file.settings[key], []);
      assert.deepEqual(decodeTransferManifest(payload).warnings, []);
    }
  }
  return paths;
}

async function abandon(folder: string) {
  const session = service(folder);
  const api = session.chunks;
  await run(session.exportForMember(exportInput, "owner"));
  await run(session.stageUpload(body, "owner"));
  await run(api.beginExport(exportInput, "member"));
  const { uploadId } = await run(api.beginUpload(fileInfo, "member"));
  await run(api.writePart({ index: 0, sha256, uploadId }, body, "member"));
  await writeFile(join(folder, "abandoned.zip.part"), bytes);
}

async function restart(directory: string) {
  const args = process.execArgv.concat(import.meta.filename, "--seed", directory);
  await promisify(execFile)(process.execPath, args, { timeout: 30000 });
  const abandoned = await names(directory);
  assert.equal(abandoned.length, 5);
  return abandoned;
}

async function checkWriters(root: string, order: "upload" | "export" | "concurrent") {
  const directory = join(root, order, "instance-transfer-uploads");
  const stale = await restart(directory);
  const live = service(directory);
  const exportOnce = () => run(live.exportForMember(exportInput, "coordinator"));
  const submit = (user: string) => run(live.stageUpload(body, user));
  const uploads = () => Promise.all([submit("first"), submit("second")]);
  async function begin() {
    if (order === "concurrent") return Promise.all([exportOnce(), uploads()] as const);
    if (order === "upload") {
      const pair = await uploads();
      return [await exportOnce(), pair] as const;
    }
    const archive = await exportOnce();
    return [archive, await uploads()] as const;
  }
  const [exported, [left, right]] = await begin();
  const files = await verifyArchives(directory, 3);
  assert(!stale.some((path) => files.includes(path)));
  assert.notEqual(left.token, right.token);
  await run(live.discard(left.token, "second"));
  await assert.rejects(run(live.apply(selection(left.token), "second")));
  assert.deepEqual(await names(directory), files);
  const apply = (owner: string, token: string) => run(live.apply(selection(token), owner));
  if (order === "concurrent") {
    const imported = await Promise.all([apply("first", left.token), apply("second", right.token)]);
    for (const item of imported) assert.deepEqual(item.agents, []);
  } else {
    await run(live.discard(left.token, "first"));
    await verifyArchives(directory, 2);
    const applied = await apply("second", right.token);
    assert.deepEqual(applied.agents, []);
  }
  await assert.rejects(apply("second", right.token));
  assert.deepEqual(await verifyArchives(directory, 1), [basename(exported)]);
  await rm(exported);
}

async function checkRetry(root: string) {
  const parent = join(root, "bad-directory");
  await writeFile(parent, "File in place of a directory");
  const folder = join(parent, "instance-transfer-uploads");
  const live = service(folder);
  const upload = () => run(live.stageUpload(body, "sender"));
  await Promise.all([assert.rejects(upload()), assert.rejects(run(live.exportForMember(exportInput, "reader")))]);
  await rm(parent);
  const staged = await upload();
  await verifyArchives(folder, 1);
  await run(live.discard(staged.token, "sender"));
  assert.deepEqual(await names(folder), []);
}

async function checkLocal(root: string) {
  const directory = join(root, "scratch", "instance-transfer-uploads");
  const retained = join(root, "customer.zip");
  await writeFile(retained, bytes);
  const live = service(directory);
  const onDisk = await run(live.stage(retained));
  const copied = await run(live.stageUpload(body, "sender"));
  await run(live.discard(onDisk.token));
  const checkContents = async () => assert.deepEqual(await readFile(retained), Buffer.from(bytes));
  await checkContents();
  await assert.rejects(run(live.stageUpload(async () => bytes.slice(0, 7), "sender")));
  await verifyArchives(directory, 1);
  await run(live.apply(selection(copied.token), "sender"));
  await checkContents();
  assert.deepEqual(await names(directory), []);
}

async function checkChunks(root: string) {
  const directory = join(root, "chunks", "instance-transfer-uploads");
  const stale = await restart(directory);
  const current = service(directory);
  const upload = await run(current.chunks.beginUpload(fileInfo, "alice"));
  const present = await names(directory);
  assert(stale.every((entry) => !present.includes(entry)));
  assert.deepEqual(await names(directory), [`${upload.uploadId}.part`]);
  const part = { uploadId: upload.uploadId, index: 0, sha256 };
  await assert.rejects(run(current.chunks.writePart(part, async () => bytes, "bob")));
  await run(current.chunks.writePart(part, async () => bytes, "alice"));
  await assert.rejects(run(current.chunks.finishUpload(upload.uploadId, "bob")));
  const preview = await run(current.chunks.finishUpload(upload.uploadId, "alice"));
  await verifyArchives(directory, 1);
  await run(current.apply({ token: preview.token, keys: [], includeSettings: false }, "alice"));
  assert.deepEqual(await names(directory), []);
  const exported = await run(current.chunks.beginExport(exportInput, "alice"));
  await verifyArchives(directory, 1);
  await run(current.chunks.finishExport(exported.exportId, "bob"));
  await verifyArchives(directory, 1);
  await run(current.chunks.finishExport(exported.exportId, "alice"));
  assert.deepEqual(await names(directory), []);
}

async function checkOverlappingUploads(root: string): Promise<void> {
  const directory = join(root, "overlapping", "instance-transfer-uploads");
  const current = service(directory);
  const part = (uploadId: string) => ({ uploadId, index: 0, sha256 });
  const first = await run(current.chunks.beginUpload({ size: bytes.length, sha256 }, "alice"));
  const second = await run(current.chunks.beginUpload({ size: bytes.length, sha256 }, "alice"));
  assert.equal(second.uploadId, first.uploadId);
  await run(current.chunks.writePart(part(first.uploadId), async () => bytes, "alice"));
  const [preview, joined] = await Promise.all([
    run(current.chunks.finishUpload(first.uploadId, "alice")),
    run(current.chunks.finishUpload(second.uploadId, "alice")),
  ]);
  assert.equal(joined.token, preview.token);
  const late = await run(current.chunks.writePart(part(second.uploadId), async () => bytes, "alice"));
  assert.equal(late.receivedBytes, bytes.length);
  assert.equal((await run(current.chunks.finishUpload(second.uploadId, "alice"))).token, preview.token);
  const third = await run(current.chunks.beginUpload({ size: bytes.length, sha256 }, "alice"));
  assert.deepEqual([third.uploadId, third.received], [first.uploadId, [0]]);
  await assert.rejects(run(current.chunks.writePart(part(first.uploadId), async () => bytes, "bob")));
  await assert.rejects(run(current.chunks.finishUpload(first.uploadId, "bob")));
  await verifyArchives(directory, 1);
  await run(current.apply({ token: preview.token, keys: [], includeSettings: false }, "alice"));
  assert.deepEqual(await names(directory), []);
  const afterApply = await run(current.chunks.beginUpload({ size: bytes.length, sha256 }, "alice"));
  assert.notEqual(afterApply.uploadId, first.uploadId);
  assert.deepEqual(afterApply.received, []);
  await assert.rejects(run(current.chunks.finishUpload(first.uploadId, "alice")));
  await run(current.chunks.abortUpload(afterApply.uploadId, "alice"));
  const wrong = createHash("sha256").update("another file").digest("hex");
  const failed = await run(current.chunks.beginUpload({ size: bytes.length, sha256: wrong }, "carol"));
  await run(current.chunks.writePart(part(failed.uploadId), async () => bytes, "carol"));
  await assert.rejects(run(current.chunks.finishUpload(failed.uploadId, "carol")));
  await assert.rejects(run(current.chunks.writePart(part(failed.uploadId), async () => bytes, "carol")));
  const retried = await run(current.chunks.beginUpload({ size: bytes.length, sha256: wrong }, "carol"));
  assert.notEqual(retried.uploadId, failed.uploadId);
  assert.deepEqual(retried.received, []);
  await run(current.chunks.abortUpload(retried.uploadId, "carol"));
  assert.deepEqual(await names(directory), []);
}

async function exerciseTransfers() {
  const directory = await mkdtemp(join(tmpdir(), "openbot-transfer-"));
  const checks: { name: string; status: "passed" | "failed" }[] = [];
  const scenarios = new Map<string, () => Promise<void>>();
  for (const action of ["upload", "export"] as const) {
    scenarios.set(`restart-${action}-first`, () => checkWriters(directory, action));
  }
  scenarios.set("concurrent-writers", () => checkWriters(directory, "concurrent"));
  scenarios.set("preparation-retry", () => checkRetry(directory));
  scenarios.set("local-file-and-invalid-upload", () => checkLocal(directory));
  scenarios.set("parts-restart-and-owner", () => checkChunks(directory));
  scenarios.set("overlapping-uploads", () => checkOverlappingUploads(directory));
  let error: string | undefined;
  try {
    for (const [name, action] of scenarios) {
      try {
        await action();
        checks.push({ status: "passed", name });
      } catch (reason) {
        checks.push({ status: "failed", name });
        error = reason instanceof Error ? reason.message : String(reason);
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    await rm(directory, { force: true, recursive: true });
    const out = join(import.meta.dirname, "..", ".openbot-build");
    await mkdir(out, { recursive: true });
    const summary = { checks, error, status: error === undefined ? "passed" : "failed" };
    await writeFile(join(out, "transfer-upload-cleanup-e2e.json"), JSON.stringify(summary, null, 2));
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  }
}
const [mode, folder] = process.argv.slice(2);
if (mode === "--seed") {
  assert(folder);
  await abandon(folder);
  process.stdout.write(JSON.stringify(await names(folder)));
} else await exerciseTransfers();
