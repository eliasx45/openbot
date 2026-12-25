import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary, MarketplaceSkillDetail } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect, Exit, Result } from "effect";
import { zipSync } from "fflate";
import { AgentLifecycleFailed } from "../src/backend/agent-service";
import { isMissingFileError } from "../src/backend/file-errors";
import { CentralAuthOperationError } from "../src/main/central-auth-effects";
import { SkillMarketplaceService } from "../src/main/skill-marketplace-service";

const fixture = {
  "SKILL.md": Buffer.from("---\nname: Weekly Brief\ndescription: Report weekly tasks.\n---\nRead the task list.\n"),
  "references/guide.md": Buffer.from("Include the dates of the reporting period.\n"),
};
const sum = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");
const request = { agentId: "editor", skillId: "weekly-brief" };
const locations = [".claude", ".agents"];
const lock = ".openbot/skills-lock.json";

function editor(workspacePath: string): AgentSummary {
  return {
    id: request.agentId,
    workspacePath,
    provider: "codex",
    model: "gpt-5",
    reasoningEffort: "medium",
    name: "Editor",
    avatarSeed: "editor",
    title: "",
    description: "",
    preview: "",
    avatarHue: null,
    avatarUrl: null,
    updatedAt: null,
    threadId: null,
    notifications: false,
  };
}

async function persistedReceipt(directory: string, listing: MarketplaceSkillDetail) {
  const stored = JSON.parse(await readFile(join(directory, lock), "utf8"));
  assert(isDynamicRecord(stored) && stored.version === 1 && isDynamicRecord(stored.skills));
  assert.deepEqual(Object.keys(stored.skills), [listing.id]);
  const record = stored.skills[listing.id];
  assert(isDynamicRecord(record) && isString(record.receiptId));
  assert.match(record.receiptId, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u);
  assert.equal(record.skillId, listing.id);
  for (const key of ["versionId", "slug", "bundleSha256", "version"] as const) assert.equal(record[key], listing[key]);
  const hashes: Record<string, string> = {};
  for (const [file, body] of Object.entries(fixture)) {
    hashes[file] = sum(body);
    for (const dir of locations) {
      const target = join(directory, dir, "skills", listing.slug, file);
      assert.deepEqual(await readFile(target), body);
    }
  }
  assert.deepEqual(record.files, hashes);
  return record.receiptId;
}

const scenarios = {
  normal: "successful receipt",
  retry: "failed receipt after commit",
  transport: "download failure",
  manifest: "invalid bundle",
  digest: "hash mismatch",
  filesystem: "local disk failure",
  refresh: "runtime refresh failure",
  die: "receipt defect",
  interrupt: "receipt interruption",
} as const;
type Scenario = keyof typeof scenarios;
type Action = "download" | "commit" | "report" | "refresh";
const committed: Action[] = ["download", "commit", "report", "refresh"];
const cases = [];

async function exercise(scenario: Scenario, workspace: string, events: Action[]) {
  const archive =
    scenario === "manifest" ? zipSync({ "references/guide.md": fixture["references/guide.md"] }) : zipSync(fixture);
  const item: MarketplaceSkillDetail = {
    id: request.skillId,
    slug: request.skillId,
    version: 2,
    versionId: "revision-2",
    name: "Weekly Brief",
    description: "Report weekly tasks.",
    instructions: "Read the task list.",
    creatorName: "Editor",
    category: "coding",
    creatorAvatarUrl: null,
    iconUrl: null,
    installs: 2,
    featured: false,
    updatedAt: "2026-10-10T12:30:00Z",
    files: Object.keys(fixture),
    bundleSha256: scenario === "digest" ? sum(Buffer.of(42)) : sum(archive),
  };
  const path = `/v1/skills/${item.id}`;
  const agent = editor(workspace);
  const receipts: string[] = [];
  const validate = () => Effect.promise(() => persistedReceipt(workspace, item));
  const service = new SkillMarketplaceService(
    {
      resolveApiUrl: (route) => new URL(route, "https://catalog.invalid").href,
      downloadAuthorized: (route) => {
        assert.equal(route, `${path}/content`);
        events.push("download");
        return scenario === "transport"
          ? Effect.fail(new CentralAuthOperationError({ cause: "download" }))
          : Effect.succeed(archive);
      },
      requestAuthorized<T>(route: string, init: RequestInit, decode: (input: unknown) => T) {
        return Effect.gen(function* () {
          if (route === path) {
            assert.equal(init.method, "GET");
            return decode(item);
          }
          assert.equal(route, `${path}/install`);
          assert.equal(init.method, "POST");
          assert.equal(new Headers(init.headers).get("Content-Type"), "application/json");
          assert(isString(init.body));
          const receiptId = yield* validate();
          assert.deepEqual(JSON.parse(init.body), { receiptId });
          events.push("commit");
          if (scenario === "die") return yield* Effect.die(new Error("Unexpected receipt error"));
          if (scenario === "interrupt") return yield* Effect.interrupt;
          events.push("report");
          receipts.push(receiptId);
          if (scenario === "retry" || scenario === "refresh")
            return yield* new CentralAuthOperationError({ cause: "receipt" });
          return decode({ installed: true });
        });
      },
    },
    () => [agent],
    (id) =>
      Effect.gen(function* () {
        assert.equal(id, agent.id);
        assert.equal(yield* validate(), receipts.at(-1));
        events.push("refresh");
        if (scenario === "refresh")
          return yield* new AgentLifecycleFailed({ operation: "refresh agent runtime", cause: "restart" });
      }),
  );
  if (scenario === "filesystem") await writeFile(join(workspace, ".agents"), "This is a regular file.");
  const attempt = () => Effect.runPromiseExit(service.install(request));
  const first = await attempt();
  switch (scenario) {
    case "transport":
    case "manifest":
    case "digest":
    case "filesystem": {
      assert(Exit.hasFails(first) && !Exit.hasInterrupts(first) && !Exit.hasDies(first));
      assert.deepEqual(events, ["download"]);
      await assert.rejects(stat(join(workspace, lock)), isMissingFileError);
      if (scenario !== "filesystem") {
        for (const target of locations)
          await assert.rejects(stat(join(workspace, target, "skills", item.slug)), isMissingFileError);
        assert.deepEqual(await Effect.runPromise(service.listInstalled(agent.id)), []);
      }
      break;
    }
    case "die":
    case "interrupt":
      assert(scenario === "die" ? Exit.hasDies(first) : Exit.hasInterrupts(first));
      assert.deepEqual(events, ["download", "commit"]);
      await persistedReceipt(workspace, item);
      break;
    case "refresh": {
      const failure = Exit.findError(first);
      assert(Result.isSuccess(failure));
      assert.equal(failure.success._tag, "SkillMarketplaceFailure");
      assert.equal(failure.success.cause, "restart");
      assert.deepEqual(events, committed);
      assert.deepEqual(receipts, [await persistedReceipt(workspace, item)]);
      break;
    }
    default: {
      assert(Exit.isSuccess(first));
      assert.equal(first.value.skillId, request.skillId);
      assert.equal(first.value.state, "installed");
      assert.deepEqual(await Effect.runPromise(service.listInstalled(agent.id)), [first.value]);
      const id = await persistedReceipt(workspace, item);
      assert.deepEqual(events, committed);
      assert.deepEqual(receipts, [id]);
      if (scenario === "retry") {
        const again = await attempt();
        assert(Exit.isSuccess(again));
        assert.deepEqual(again.value, first.value);
        assert.deepEqual(events, committed.concat(committed));
        assert.deepEqual(receipts, [id, id]);
        assert.equal(await persistedReceipt(workspace, item), id);
      }
    }
  }
}

function isScenario(name: string): name is Scenario {
  return Object.hasOwn(scenarios, name);
}
for (const [scenario, name] of Object.entries(scenarios)) {
  assert(isScenario(scenario));
  const events: Action[] = [];
  const workspace = await mkdtemp(join(tmpdir(), "openbot-receipt-journal-"));
  const count = (action: Action) => events.filter((e) => e === action).length;
  let reason: string | undefined;
  try {
    await exercise(scenario, workspace, events);
  } catch (error) {
    reason = `${error instanceof assert.AssertionError ? "Check" : "Operation"} failed after ${events.at(-1) ?? "setup"}.`;
  } finally {
    await rm(workspace, { force: true, recursive: true });
  }
  cases.push({
    name,
    status: reason ? "fail" : "pass",
    reason,
    downloads: count("download"),
    receiptAttempts: count("commit"),
    receipts: count("report"),
    refreshes: count("refresh"),
  });
}
const status = cases.some((item) => item.reason) ? "fail" : "pass";
const output = JSON.stringify({ status, cases }, null, 2);
await mkdir(".openbot-build", { recursive: true });
await writeFile(".openbot-build/skill-install-receipt-e2e.json", `${output}\n`);
process.stdout.write(`${output}\n`);
if (status === "fail") process.exitCode = 1;
