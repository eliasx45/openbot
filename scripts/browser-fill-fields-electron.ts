import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { redactText } from "@openbot/logging";
import { Deferred, Effect, Fiber } from "effect";
import { app, type BrowserWindow, type WebContents, webContents } from "electron";
import { z } from "zod";
import type { BrowserOperationError } from "../src/backend/browser-effects";
import { BrowserHost } from "../src/backend/browser-host";
import { BROWSER_DYNAMIC_TOOLS } from "../src/backend/browser-tools";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { DynamicToolCallParams, DynamicToolResult } from "../src/backend/protocol";
import {
  argument,
  controlStarted,
  destroyFixture,
  fixtureProgress,
  hiddenFixtureWindow,
  launchFixture,
  listenOnLoopback,
} from "./browser-electron-fixture";
import { parseBrowserToolText } from "./browser-snapshot-text";

const names = ["run-id", "source-sha", "fixture-root", "report-path", "bun-version", "harness-runtime"] as const;
const options = z
  .record(z.enum(names), z.string().min(1))
  .parse(Object.fromEntries(names.map((name) => [name, argument(name)])));
const runId = options["run-id"];
const root = options["fixture-root"];
const report = options["report-path"];
const { cases, phase: stage, recordCases: pass, currentPhase } = fixtureProgress(runId);
const marker = "synthetic-capture-marker-729104";
let nativeFocusEvents = 0;

async function save<Details extends { status: "passed" | "failed" }>(details: Details) {
  const json = JSON.stringify(
    { runId, sourceSha: options["source-sha"], cases, nativeFocusEvents, ...details },
    null,
    2,
  );
  assert.ok(!json.includes(marker), "The artifact contains the private page error.");
  await mkdir(dirname(report), { recursive: true });
  await writeFile(report, `${json}\n`);
}

const evidence = z.object({
  form: z.string(),
  field: z.string(),
  trusted: z.boolean(),
  submitted: z.boolean(),
  values: z.record(z.string(), z.string()),
});
const receipts = new Map<string, z.infer<typeof evidence>[]>();
const snapshot = z.object({
  tabId: z.string(),
  revision: z.number(),
  elements: z.array(z.object({ name: z.string(), ref: z.string() })),
});
const outcome = z.object({
  tabId: z.string(),
  inputCompleted: z.boolean(),
  confirmed: z.array(z.number()),
  failedIndex: z.number().nullable(),
  uncertainIndex: z.number().nullable(),
  status: z.enum(["completed", "partial", "refused", "snapshot_failed"]),
  reason: z.string().optional(),
  snapshot: snapshot.omit({ elements: true }).optional(),
});

function page(mode: string, id: string) {
  const controls: string[] = [];
  const count = mode === "seventeen" ? 17 : 8;
  const types = ["text", "search", "tel", "url", "email"];
  for (let n = 1; n <= count; n++) {
    const attrs = `id="f${n}" name="f${n}"`;
    const type = mode === "text-types" ? types[(n - 1) % types.length] : "text";
    const flags = n === 2 && (mode === "disabled" || mode === "readonly") ? mode : "";
    const control =
      n === 8 && mode === "text-types"
        ? `<textarea ${attrs}>before</textarea>`
        : `<input ${attrs} type="${type}" value="before" ${flags}>`;
    controls.push(`<label for="f${n}">Field ${n}</label>${control}`);
  }
  const extras = new Map([
    ["password", '<input aria-label="Sensitive" type="password">'],
    ["otp", '<input aria-label="Sensitive" autocomplete="one-time-code">'],
    ["card", '<input aria-label="Sensitive" autocomplete="section-pay billing cc-number">'],
    ["frame", '<iframe title="Subframe" srcdoc="<label>Frame field<input></label>"></iframe>'],
    ["editable", '<div aria-label="Editable" role="textbox" contenteditable="true">before</div>'],
  ]);
  return `<!doctype html><meta charset="UTF-8"><form>
    ${controls.join("\n")}${extras.get(mode) ?? ""}<button>Send</button></form>
    <script>
      const form = ${JSON.stringify(id)};
      const pending = [];
      window.flushInputs = () => Promise.all(pending);
      function send(event) {
        const submitted = event.type === "submit";
        if (submitted) event.preventDefault();
        const field = event.target.id;
        const values = Object.fromEntries(new FormData(document.forms[0]));
        const body = JSON.stringify({ form, field, submitted, trusted: event.isTrusted, values });
        pending.push(fetch("/delivery", { body, method: "POST", keepalive: true }));
        if (field !== "f1") return;
        const second = document.getElementById("f2");
        switch (${JSON.stringify(mode)}) {
          case "replace-next": second.replaceWith(second.cloneNode(true)); break;
          case "remove-next": second.remove(); break;
          case "value-next": second.value = "page edit"; break;
          case "sensitive-next": second.autocomplete = "one-time-code"; break;
          case "reload": location.reload(); break;
          case "navigate": location.assign("/form?id=" + form + "&mode=ordinary"); break;
        }
      }
      document.addEventListener("input", send, true);
      document.addEventListener("submit", send, true);
    </script>`;
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method === "POST" && url.pathname === "/delivery") {
    let payload = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      payload += chunk;
    });
    request.once("end", () => {
      try {
        const event = evidence.parse(JSON.parse(payload));
        const list = receipts.get(event.form);
        assert.ok(list);
        list.push(event);
        response.writeHead(204).end();
      } catch {
        response.writeHead(400).end();
      }
    });
    return;
  }
  const id = url.searchParams.get("id") ?? "";
  const mode = url.searchParams.get("mode") ?? "ordinary";
  if (!receipts.has(id) || !/^[a-z-]+$/.test(mode)) {
    response.writeHead(404).end();
    return;
  }
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.end(page(mode, id));
});

function body(result: DynamicToolResult) {
  const content = result.contentItems.find((item) => item.type === "inputText");
  assert.ok(content?.type === "inputText");
  return parseBrowserToolText(content.text);
}

const owner = { ownerAgentId: "fixture-agent", threadId: "fixture-thread" };
function request(tool: string, args: unknown): DynamicToolCallParams {
  return {
    tool,
    arguments: args,
    ...owner,
    namespace: "openbot_browser",
    callId: randomUUID(),
    turnId: "fixture-turn",
  };
}

type Request = ReturnType<typeof request>;
type Values = Array<{ ref: string; text: string }>;

function harness(host: BrowserHost, origin: string) {
  let inputs = 0;
  const invoke = (params: Request) => {
    if (params.tool === "fill_fields" || params.tool === "type") inputs++;
    return runCauseEffect(host.handleDynamicTool(params));
  };
  async function inspect(tabId: string, full = false) {
    const result = await invoke(request("snapshot", { tabId, image: "never", full }));
    assert.equal(result.success, true);
    return snapshot.parse(body(result));
  }
  async function open(mode = "ordinary") {
    stage(mode);
    const id = randomUUID();
    receipts.set(id, []);
    const tab = await runCauseEffect(
      host.open(`${origin}/form?id=${id}&mode=${mode}`, owner.threadId, owner.ownerAgentId),
    );
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === tab.url);
    assert.ok(contents, "The fixture has no browser contents.");
    const initial = await inspect(tab.id);
    const { revision, tabId } = initial;
    assert.equal(tabId, tab.id);
    const field = (name: string) => {
      const match = initial.elements.find((element) => element.name === name);
      assert.ok(match, `The snapshot does not contain ${name}.`);
      return match.ref;
    };
    const fields = Array.from({ length: 8 }, (_, i) => ({ ref: field(`Field ${i + 1}`), text: `fill-${i + 1}` }));
    const batch = (list: Values = fields, timeoutMs = 10_000) =>
      request("fill_fields", { tabId, revision, fields: list, timeoutMs });
    const recorded = () => receipts.get(id) ?? [];
    const drain = async () => {
      if (!contents.isDestroyed()) await contents.executeJavaScript("window.flushInputs?.().then(() => true)", false);
      return recorded();
    };
    async function fill(list: Values = fields) {
      const result = await invoke(batch(list));
      await drain();
      return { result, data: outcome.parse(body(result)) };
    }
    async function reverse() {
      const fresh = await inspect(tabId, true);
      const entry = fresh.elements.find((item) => item.name === "Field 8");
      assert.ok(entry);
      const target = { ref: entry.ref, revision: fresh.revision, kind: "ref" };
      const result = await invoke(request("type", { tabId, target, text: "reverse" }));
      assert.ok(result.success);
      assert.ok((await drain()).some((event) => event.values.f8 === "reverse"));
    }
    const close = () => runCauseEffect(host.close(tabId));
    return { contents, fields, field, tabId, revision, batch, recorded, fill, drain, reverse, close };
  }
  return { host, invoke, inspect, open, inputs: () => inputs };
}

type Harness = ReturnType<typeof harness>;
type Form = Awaited<ReturnType<Harness["open"]>>;

function instrument(contents: WebContents) {
  const original = contents.debugger.sendCommand.bind(contents.debugger);
  let snapshots = 0;
  contents.debugger.sendCommand = (method, args, session) => {
    if (method === "Page.getLayoutMetrics") snapshots++;
    return original(method, args, session);
  };
  return {
    snapshots: () => snapshots,
    restore() {
      if (!contents.isDestroyed()) contents.debugger.sendCommand = original;
    },
  };
}

function trusted(form: Form) {
  const events = form.recorded();
  assert.ok(events.every((event) => event.trusted && !event.submitted));
  assert.equal(new Set(events.map((event) => event.field)).size, 8);
}

async function validForms({ open }: Harness) {
  assert.ok(BROWSER_DYNAMIC_TOOLS.flatMap((item) => item.tools).some((item) => item.name === "fill_fields"));
  pass("original-deferred-catalog");
  const ordinary = await open();
  const metrics = instrument(ordinary.contents);
  const { result, data } = await ordinary.fill();
  metrics.restore();
  assert.ok(result.success && data.inputCompleted);
  assert.equal(data.status, "completed");
  assert.deepEqual(data.confirmed, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(metrics.snapshots(), 1);
  trusted(ordinary);
  assert.equal(ordinary.recorded().length, 8);
  const last = ordinary.recorded().at(-1)?.values;
  for (const [i, field] of ordinary.fields.entries()) assert.equal(last?.[`f${i + 1}`], field.text);
  pass("eight-fields-one-snapshot", "trusted-input-no-submit");
  await ordinary.reverse();
  await ordinary.close();
  pass("single-type-after-success");
  const varied = await open("text-types");
  const inputs = varied.fields.map(({ ref, text }, i) => ({
    ref,
    text: i === 0 ? "" : i === 7 ? "첫 줄\nsecond line" : text,
  }));
  assert.ok((await varied.fill(inputs)).result.success);
  assert.ok(varied.recorded().some((event) => event.values.f1 === ""));
  await varied.close();
  pass("native-text-types-textarea-empty-replacement");
}

async function limits({ open, invoke }: Harness) {
  for (const label of ["stale-revision", "missing-ref", "duplicate-ref", "utf8-byte-limit"]) {
    const form = await open();
    const first = { ref: form.field("Field 1"), text: "short" };
    const revision = form.revision + Number(label === "stale-revision");
    let fields = form.fields;
    if (label === "duplicate-ref") fields = [first, first];
    if (label === "missing-ref") fields = [{ ...first, ref: "absent" }];
    if (label === "utf8-byte-limit") fields = [{ ...first, text: "한".repeat(6000) }];
    const response = await invoke(request("fill_fields", { revision, fields, tabId: form.tabId }));
    assert.equal(response.success, false, label);
    assert.equal((await form.drain()).length, 0);
    await form.reverse();
    await form.close();
    pass(label);
  }
  pass("single-type-after-refusal");
  const many = await open("seventeen");
  const fields = Array.from({ length: 17 }, (_, i) => ({ ref: many.field(`Field ${i + 1}`), text: String(i) }));
  assert.equal((await invoke(many.batch(fields))).success, false);
  assert.equal((await many.drain()).length, 0);
  assert.ok((await many.fill(fields.slice(0, 16))).result.success);
  await many.close();
  pass("sixteen-and-seventeen-fields");
  const exact = await open();
  const text = `${"가".repeat(5461)}x`;
  assert.equal(Buffer.byteLength(text), 16384);
  assert.ok((await exact.fill([{ ref: exact.field("Field 1"), text }])).result.success);
  await exact.close();
  pass("exact-utf8-byte-limit");
}

async function refuseUnsafe({ open }: Harness) {
  const targets = {
    hidden: "Field 2",
    readonly: "Field 2",
    disabled: "Field 2",
    password: "Sensitive",
    otp: "Sensitive",
    card: "Sensitive",
    frame: "Frame field",
    editable: "Editable",
  };
  for (const [mode, label] of Object.entries(targets)) {
    const form = await open(mode);
    if (mode === "hidden") await form.contents.executeJavaScript("document.getElementById('f2').hidden = true", false);
    const list = ["Field 1", label].map((name) => ({ ref: form.field(name), text: "ordinary" }));
    const { result, data } = await form.fill(list);
    assert.equal(result.success, false, mode);
    assert.equal(form.recorded().length, 0);
    if (mode === "hidden") assert.equal(data.reason, "invalid_target");
    await form.close();
    pass(`preflight-${mode}`);
  }
  for (const mode of ["value-next", "remove-next", "replace-next", "sensitive-next", "navigate", "reload"]) {
    const form = await open(mode);
    const { data } = await form.fill();
    assert.equal(data.status, "partial");
    assert.equal(form.recorded().length, 1);
    const documentChanged = mode === "navigate" || mode === "reload";
    if (!documentChanged) {
      assert.deepEqual(data.confirmed, [0]);
      assert.equal(data.failedIndex, 1);
    }
    await form.close();
    pass(documentChanged ? `document-${mode}` : mode);
  }
}
async function ownership({ open, host, invoke, inspect }: Harness) {
  const form = await open();
  for (const invalid of [{ ownerAgentId: "other-agent" }, { threadId: "other-thread" }]) {
    const response = await invoke({ ...form.batch(), ...invalid });
    assert.equal(response.success, false);
  }
  assert.equal((await form.drain()).length, 0);
  pass("agent-and-thread-ownership");
  await runCauseEffect(host.beginTakeover(form.tabId));
  try {
    assert.equal((await invoke(form.batch())).success, false);
    assert.equal((await form.drain()).length, 0);
  } finally {
    host.endTakeover(form.tabId);
  }
  pass("takeover-refusal");
  const { protocol } = form.contents.session;
  await protocol.handle(
    "https",
    () =>
      new Response(
        '<input aria-label="Ordinary" id="ordinary"><input type="password" aria-label="Password" id="password">',
        { headers: { "Content-Type": "text/html" } },
      ),
  );
  try {
    const page = await runCauseEffect(
      host.open("https://fill-protection.openbot.test/", owner.threadId, owner.ownerAgentId),
    );
    const { elements, revision } = await inspect(page.id);
    const ordinary = elements.find((item) => item.name === "Ordinary");
    const password = elements.find((item) => item.name === "Password");
    assert.ok(ordinary && password);
    const tabId = page.id;
    const pending = await runCauseEffect(
      host.prepareSecret(
        request("submit_secret", {
          tabId,
          method: "password",
          submission: "on_input",
          targets: [{ kind: "ref", revision, ref: password.ref }],
        }),
      ),
    );
    try {
      const fields = [{ ref: ordinary.ref, text: "fixture" }];
      const result = await invoke(request("fill_fields", { tabId, revision, fields }));
      assert.equal(result.success, false);
    } finally {
      pending.cancel();
      await runCauseEffect(host.close(tabId));
    }
  } finally {
    await protocol.unhandle("https");
    await form.close();
  }
  pass("synthetic-pending-secret-protection");
}

async function brokenSnapshot({ open, invoke }: Harness) {
  const form = await open();
  const api = form.contents.debugger;
  const send = api.sendCommand.bind(api);
  api.sendCommand = async (command, args, session) => {
    if (command === "Page.getLayoutMetrics") throw new Error(`password=${marker}`);
    return send(command, args, session);
  };
  try {
    const { data, result } = await form.fill();
    assert.equal(result.success, false);
    assert.equal(data.status, "snapshot_failed");
    assert.ok(data.inputCompleted);
    assert.deepEqual(data.confirmed, [0, 1, 2, 3, 4, 5, 6, 7]);
    assert.ok(!JSON.stringify(result).includes(marker));
  } finally {
    api.sendCommand = send;
  }
  const followup = await invoke(request("snapshot", { tabId: form.tabId, image: "never" }));
  assert.ok(!JSON.stringify(followup).includes(marker));
  await form.close();
  pass("capture-failure-preserves-completion", "redacted-page-exception");
}

function gate() {
  const latch = Deferred.makeUnsafe<void>();
  return {
    wait: () => Effect.runPromise(Deferred.await(latch)),
    open: () => {
      Deferred.doneUnsafe(latch, Effect.void);
    },
    ready: () => Deferred.isDoneUnsafe(latch),
  };
}

async function queuedAbort({ open, host, invoke }: Harness) {
  const form = await open();
  const entered = gate();
  const release = gate();
  const api = form.contents.debugger;
  const send = api.sendCommand.bind(api);
  api.sendCommand = async (command, args, session) => {
    const response = await send(command, args, session);
    if (command === "Page.getLayoutMetrics" && !entered.ready()) {
      entered.open();
      await release.wait();
    }
    return response;
  };
  const blocking = invoke(request("snapshot", { tabId: form.tabId, image: "never" }));
  try {
    await entered.wait();
    const params = form.batch();
    const queued = controlStarted(host, params.callId);
    const work = Effect.runFork(host.handleDynamicTool(params));
    await queued;
    await Effect.runPromise(Fiber.interrupt(work));
  } finally {
    release.open();
    await blocking;
    api.sendCommand = send;
  }
  assert.equal((await form.drain()).length, 0);
  await form.reverse();
  await form.close();
  pass("cancel-before-dispatch", "single-type-after-interruption");
}

const interruptions = ["cancel", "deadline", "owned-cancel", "owned-deadline", "takeover", "close"] as const;
type Interruption = (typeof interruptions)[number];

async function duringInput(harness: Harness, mode: Interruption) {
  const { open, host, invoke } = harness;
  const form = await open();
  const label = `during-input-${mode}`;
  stage(label);
  const api = form.contents.debugger;
  const { tabId } = form;
  if (!mode.startsWith("owned-")) {
    if (api.isAttached()) api.detach();
    api.attach("1.3");
  }
  const deadline = mode.endsWith("deadline");
  const cancel = mode.endsWith("cancel");
  const dispatched = gate();
  const release = gate();
  const destroyed = gate();
  let snapshots = 0;
  let overtook = false;
  const tabChanges: Fiber.Fiber<void, BrowserOperationError>[] = [];
  if (mode === "close") form.contents.once("destroyed", destroyed.open);
  const send = api.sendCommand.bind(api);
  api.sendCommand = async (command, args, session) => {
    if (dispatched.ready()) {
      if (command === "Page.getLayoutMetrics") snapshots++;
      if (command === "Input.insertText" && !release.ready()) overtook = true;
    }
    const value = await send(command, args, session);
    if (command !== "Input.insertText" || dispatched.ready()) return value;
    dispatched.open();
    if (mode === "takeover" || mode === "close") {
      const action = mode === "close" ? host.close(tabId) : Effect.asVoid(host.beginTakeover(tabId));
      tabChanges.push(Effect.runFork(action));
    } else {
      await release.wait();
    }
    return value;
  };
  const work = Effect.runFork(host.handleDynamicTool(form.batch(form.fields, deadline ? 3000 : 10_000)));
  const restore = () => {
    if (form.contents.isDestroyed()) return;
    api.sendCommand = send;
    if (api.isAttached()) api.detach();
  };
  try {
    await dispatched.wait();
    if (cancel) work.interruptUnsafe();
    if (deadline || mode === "close" || mode === "takeover") {
      const response = await runCauseEffect(Fiber.join(work));
      assert.equal(response.success, false);
      if (mode !== "takeover") {
        const data = outcome.parse(body(response));
        assert.equal(data.reason, deadline ? "deadline" : "tab_closed");
        assert.deepEqual(data.confirmed, []);
        assert.equal(data.uncertainIndex, 0);
      }
    }
    if (deadline || cancel) {
      const params = request("snapshot", { tabId, image: "never" });
      const started = controlStarted(host, params.callId);
      const queued = invoke(params);
      await started;
      assert.equal(snapshots, 0, "The queued capture ran before the input acknowledgement.");
      release.open();
      await Effect.runPromise(Fiber.await(work));
      await queued;
      await form.reverse();
    } else {
      assert.equal(tabChanges.length, 1, `Expected one tab change during ${mode}.`);
      await runCauseEffect(Fiber.joinAll(tabChanges));
      if (mode === "close") {
        await destroyed.wait();
        assert.ok(form.contents.isDestroyed());
      } else {
        host.endTakeover(tabId);
      }
    }
    assert.equal(overtook, false);
    restore();
    const events = await form.drain();
    const delivered = events.filter(
      (event) => event.field !== "f8" || !event.values.f8 || !"reverse".startsWith(event.values.f8),
    );
    assert.deepEqual(
      delivered.map((event) => event.field),
      ["f1"],
    );
    await form.close();
    pass(label);
  } finally {
    release.open();
    work.interruptUnsafe();
    await Effect.runPromise(Fiber.await(work));
    restore();
    await Effect.runPromise(Fiber.awaitAll(tabChanges));
  }
}

async function measure(test: Harness, kind: "batch" | "single") {
  const form = await test.open();
  const monitor = instrument(form.contents);
  const before = test.inputs();
  const start = performance.now();
  let bytes = 0;
  try {
    if (kind === "batch") {
      const { result } = await form.fill();
      assert.ok(result.success);
      bytes = Buffer.byteLength(JSON.stringify(result));
    } else {
      let revision = form.revision;
      for (const { ref, text } of form.fields) {
        const target = { kind: "ref", ref, revision };
        const response = await test.invoke(request("type", { tabId: form.tabId, target, text, snapshot: true }));
        assert.ok(response.success);
        revision = snapshot.pick({ revision: true }).parse(body(response)).revision;
        bytes += Buffer.byteLength(JSON.stringify(response));
      }
      await form.drain();
    }
    const ms = performance.now() - start;
    trusted(form);
    const expected = kind === "batch" ? 1 : 8;
    if (kind === "batch") assert.equal(form.recorded().length, 8);
    const calls = test.inputs() - before;
    const snapshots = monitor.snapshots();
    assert.equal(calls, expected);
    assert.equal(snapshots, expected);
    return { ms, bytes, calls, snapshots };
  } finally {
    monitor.restore();
    await form.close();
  }
}

function distribution(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  assert.equal(sorted.length, 20);
  return { p50: sorted[9], p95: sorted[18] };
}

async function benchmark(test: Harness) {
  const warmupPairs = 3;
  const samples = [];
  for (let run = 0; run < warmupPairs + 20; run++) {
    const warmup = run < warmupPairs;
    const [batch, single] =
      run % 2 === 0 ? [await measure(test, "batch"), await measure(test, "single")] : await reversePair(test);
    if (!warmup)
      samples.push({
        batchMs: batch.ms,
        singleMs: single.ms,
        batchBytes: batch.bytes,
        singleBytes: single.bytes,
        batchSnapshots: batch.snapshots,
        singleSnapshots: single.snapshots,
        batchCalls: batch.calls,
        singleCalls: single.calls,
      });
    process.stdout.write(`${JSON.stringify({ runId, warmup, pairedRun: run + 1 })}\n`);
  }
  const hostExecutionMs = {
    batch: distribution(samples.map((sample) => sample.batchMs)),
    single: distribution(samples.map((sample) => sample.singleMs)),
  };
  pass("twenty-warm-paired-runs");
  return { samples, warmupPairs, measuredPairs: samples.length, hostExecutionMs };
}

async function reversePair(test: Harness) {
  const single = await measure(test, "single");
  return [await measure(test, "batch"), single] as const;
}

async function runFixture(host: BrowserHost, origin: string, window: BrowserWindow) {
  const test = harness(host, origin);
  await validForms(test);
  await limits(test);
  await refuseUnsafe(test);
  await ownership(test);
  await queuedAbort(test);
  for (const mode of interruptions) await duringInput(test, mode);
  await brokenSnapshot(test);
  const timings = await benchmark(test);
  assert.ok(!window.isVisible());
  assert.equal(nativeFocusEvents, 0);
  pass("hidden-window-no-native-focus");
  await save({
    status: "passed",
    platform: process.platform,
    architecture: process.arch,
    versions: {
      node: process.version,
      bun: options["bun-version"],
      harnessNodeCompatibility: options["harness-runtime"],
      electron: process.versions.electron,
      chromium: process.versions.chrome,
    },
    ...timings,
    toolCallsPerPair: { batch: 1, single: 8 },
    snapshotCountsPerPair: { batch: 1, single: 8 },
    limits: { fields: 16, combinedUtf8Bytes: 16384, totalDeadlineMs: 30000 },
    scope:
      "The test uses a hidden window, a temporary profile and synthetic forms. Times cover host operations only. The test makes no provider calls and measures no token use or model speed.",
  });
}

async function start() {
  let host: BrowserHost | undefined;
  let window: BrowserWindow | undefined;
  let exit = 1;
  try {
    stage("entry-start");
    const port = await listenOnLoopback(server);
    stage("loopback-listening");
    await app.whenReady();
    stage("electron-ready");
    app.on("browser-window-focus", () => {
      nativeFocusEvents++;
    });
    window = hiddenFixtureWindow();
    host = new BrowserHost(window, join(root, "downloads"), join(root, "tabs.json"));
    stage("hidden-window-created");
    await runFixture(host, `http://127.0.0.1:${port}`, window);
    exit = 0;
  } catch (error) {
    await save({ status: "failed", phase: currentPhase(), reason: redactText(String(error)) });
  } finally {
    stage("native-cleanup");
    await destroyFixture(host, window);
    await new Promise<void>((done) => server.close(() => done()));
    app.exit(exit);
  }
}

void launchFixture(root, start);
