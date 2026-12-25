import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readScriptArguments } from "./script-arguments";

const projectRoot = resolve(import.meta.dirname, "..");

const MEASURED_SECONDS: Readonly<Record<string, number>> = {
  "typecheck:api": 3,
  "test:api": 12,
  "test:billing-snapshot": 3,
  "test:account-activity": 1,
  "test:server-usage": 1,
  "test:remote-auth-events": 1,
  "test:slack-workspace-release": 1,
  "test:remote-signal-homes": 65,
  "test:session-idle-expiry": 58,
  "test:auth-retention": 1,
  "test:remote-resume-batch": 1,
  "test:host-credential-replica": 1,
  "test:worker-isolate-reuse": 5,
  "test:session-ticket-replica": 16,
  "test:session-start-ticket": 2,
  "test:host-replica-reads": 1,
  "test:host-d1-truth-replica-reads": 1,
  "test:d1-replica-reads-all": 60,
  "test:signal-entry-failover": 2,
  "test:invite-acceptance": 1,
  "test:host-key-handover": 1,
  "test:cloud-authorization": 4,
  "test:hosted-failing-stop": 1,
  "test:hosted-retention-wake": 1,
  "test:hosted-passed-run-grace": 1,
  "test:hosted-operator-host": 1,
  "test:hosted-operator-pool": 1,
  "test:hosted-pool-assignment": 1,
  "test:hosted-pool-refill": 1,
  "test:purchase-alert": 1,
  "test:credits": 2,
  "test:credit-media": 1,
  "test:google-apps-credits": 1,
  "test:uploaded-content": 28,
  "test:mobile-connected-devices": 1,
  "test:account-deletion": 1,
  "test:server-analytics-linking": 1,
  "test:watch-sessions": 1,
  "test:smtp-stall": 129,
  "test:vies-check": 6,
  "test:keep-previous-assets": 1,
  "test:host-state-object": 29,
  "test:host-state-sessions": 33,
  "test:account-live": 44,
  "test:host-list-copy": 60,
  "test:host-list-replica-reads": 1,
  "test:access-token-revoke": 61,
  "test:session-read-cuts": 58,
  "test:host-live": 102,
  "test:apns-provider-token": 2,
  "test:github-installation-tokens": 4,
  "test:extension-sign-in-list": 27,
  "test:wallet-token-reads": 31,
  "test:membership-truth": 28,
  "test:catalog-site-reads": 28,
  "test:hosted-server-d1-cuts": 27,
  "test:session-feed-shared": 54,
  "api:build:check": 30,
};

const USAGE = `Usage: bun run check:api [--shard=<number>/<count>] [--list]

Runs the account service checks in order and stops at the first failure.
  --shard=1/2  Run only the first of two parts. Each check is in exactly one part.
  --list       Print the names of the checks and run nothing.`;

const parsed = readScriptArguments({
  usage: USAGE,
  options: { shard: { type: "string" }, list: { type: "boolean" } },
});
if (parsed !== null) runChecks(checksOfShard(parsed.values.shard ?? "1/1"), parsed.values.list === true);

function checksOfShard(value: string): string[] {
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
  const shard = Number(match?.[1]);
  const count = Number(match?.[2]);
  if (!match || shard > count) throw new Error(`'${value}' is not a shard. Use a value such as 1/2.`);
  const shards = Array.from({ length: count }, () => ({ seconds: 0, checks: new Set<string>() }));
  const longestFirst = Object.entries(MEASURED_SECONDS).sort(([, left], [, right]) => right - left);
  for (const [check, seconds] of longestFirst) {
    const shortest = shards.reduce((best, candidate) => (candidate.seconds < best.seconds ? candidate : best));
    shortest.checks.add(check);
    shortest.seconds += seconds;
  }
  const selected = shards[shard - 1]?.checks;
  if (!selected || selected.size === 0) throw new Error(`Shard ${value} has no checks.`);
  return Object.keys(MEASURED_SECONDS).filter((check) => selected.has(check));
}

function runChecks(checks: readonly string[], listOnly: boolean): void {
  if (listOnly) {
    process.stdout.write(`${checks.join("\n")}\n`);
    return;
  }
  for (const check of checks) {
    const { status, error } = spawnSync(process.execPath, ["run", check], { cwd: projectRoot, stdio: "inherit" });
    if (error) throw error;
    if (status !== 0) {
      process.stderr.write(`${check} failed.\n`);
      process.exitCode = status ?? 1;
      return;
    }
  }
}
