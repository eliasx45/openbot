import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountUsage, AccountUsageLimit } from "@openbot/contracts/ipc";
import { Effect, Exit, Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentClient } from "../agent-client";
import type { AgentCliInfo } from "../cli";
import { runCauseEffect } from "../effect-boundary";
import { ProviderAccountStore, type StoredProviderAccount } from "./provider-account-store";
import { ProviderAccountFailed, ProviderAccounts, type ProviderAccountsHost } from "./provider-accounts";
import { isNetworkUsageFailure, UsageReadGate } from "./usage-read-gate";

// Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): Elias's Usage popover lost an account
// (Claude hakifx91, also ChatGPT and Gemini ones) whenever its usage read failed or timed out, mostly on a
// Wi-Fi switch, and got it back on a later read. A failed, timed-out, offline or parallel read now keeps the
// account listed with its last known reading, marked stale.

type Behaviour = { kind: "ok"; percent: number } | { kind: "fail"; message: string } | { kind: "hang" };

interface FakeClient {
  provider: "codex";
  home: string;
}

/** The test stubs only the parts of a type that the code under test reads. */
function isStub<T>(value: unknown): value is T {
  return value !== null;
}

function stubbed<T>(value: unknown): T {
  if (!isStub<T>(value)) throw new Error("No stub.");
  return value;
}

function usage(percent: number): AccountUsage {
  return {
    limits: [
      {
        id: "codex",
        primary: { usedPercent: percent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1_000) + 3_600 },
        secondary: null,
      },
    ],
  };
}

describe("fork: usage accounts stay listed when their read fails", () => {
  let root: string;
  let scope: Scope.Closeable;
  let store: ProviderAccountStore;
  let accounts: ProviderAccounts;
  let first: StoredProviderAccount;
  let second: StoredProviderAccount;
  const behaviour = new Map<string, Behaviour>();
  const reads = new Map<string, number>();
  let skew = 0;

  const homeOf = (client: AgentClient) => stubbed<FakeClient>(client).home;
  const byHome = (home: string) => store.list("codex").find((account) => store.home(account) === home)?.id ?? "";
  const set = (account: StoredProviderAccount, next: Behaviour) => behaviour.set(account.id, next);
  const read = (): Promise<AccountUsageLimit[]> => runCauseEffect(accounts.usage("codex", undefined));
  const of = (limits: AccountUsageLimit[], account: StoredProviderAccount) =>
    limits.find((limit) => limit.accountId === account.id);
  /** Moves the clock past the gate's read interval, so the next usage call reads again. */
  const later = (ms: number) => {
    skew += ms;
  };

  beforeEach(async () => {
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + skew);
    root = mkdtempSync(join(tmpdir(), "openbot-usage-offline-"));
    scope = Scope.makeUnsafe();
    store = new ProviderAccountStore(join(root, "accounts.json"), join(root, "accounts"));
    const host: ProviderAccountsHost = {
      scope: () => scope,
      cli: () => stubbed<AgentCliInfo>({ executable: "/bin/false", version: "1.0.0", source: "system" }),
      defaultLogin: () => null,
      signInVariables: () => ({}),
      apiKey: () => null,
      accountKey: () => null,
      saveAccountKey: () => Effect.void,
      defaultUsesApiKey: () => false,
      signInTemp: () => undefined,
      authenticate: (_provider, _cli, environment) => {
        const home = Object.values(environment)[0] ?? "";
        return Effect.succeed({
          client: stubbed<AgentClient>({ provider: "codex", home } satisfies FakeClient),
          account: { type: "chatgpt" as const, email: `${byHome(home)}@example.com`, planType: null },
        });
      },
      stopClient: () => Effect.void,
      agentClients: () => [],
      defaultSignedOut: () => false,
      isAccountBusy: () => false,
      stopAgentClients: () => Effect.void,
      readUsage: (client) =>
        Effect.suspend(() => {
          const id = byHome(homeOf(client));
          reads.set(id, (reads.get(id) ?? 0) + 1);
          const next = behaviour.get(id) ?? { kind: "ok", percent: 0 };
          if (next.kind === "hang") return Effect.never;
          if (next.kind === "fail") return Effect.fail(new ProviderAccountFailed({ cause: new Error(next.message) }));
          return Effect.succeed(usage(next.percent));
        }),
      readModels: () => Effect.succeed(null),
      resetCredits: () => undefined,
      consumeUsageReset: () => Effect.die("unused"),
      changed: () => undefined,
      usageChanged: () => undefined,
      redact: (text) => text,
    };
    accounts = new ProviderAccounts(store, host);
    const made = [await runCauseEffect(store.create("codex")), await runCauseEffect(store.create("codex"))];
    if (!made[0] || !made[1]) throw new Error("The store made no account.");
    [first, second] = [made[0], made[1]];
    set(first, { kind: "ok", percent: 40 });
    set(second, { kind: "ok", percent: 10 });
    await runCauseEffect(accounts.checkAll("codex"));
    await vi.waitFor(() => {
      const rows = accounts.rows("codex", null, null) ?? [];
      expect(rows.filter((row) => row.state === "connected").map((row) => row.id)).toEqual(
        expect.arrayContaining([first.id, second.id]),
      );
    });
    reads.clear();
  });

  afterEach(async () => {
    vi.useRealTimers();
    behaviour.clear();
    reads.clear();
    skew = 0;
    await runCauseEffect(Scope.close(scope, Exit.void));
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps an account whose read fails, with its last reading marked stale", async () => {
    later(5 * 60_000);
    set(first, { kind: "fail", message: "getaddrinfo ENOTFOUND chatgpt.com" });
    set(second, { kind: "ok", percent: 12 });
    const limits = await read();
    expect(of(limits, first)).toMatchObject({ stale: true, primary: { usedPercent: 40 } });
    expect(of(limits, first)?.readAt).toEqual(expect.any(Number));
    expect(of(limits, second)).toMatchObject({ primary: { usedPercent: 12 } });
    expect(of(limits, second)?.stale).toBeUndefined();
  });

  it("times one hanging account out on its own and keeps it listed; the others stay fresh", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    later(5 * 60_000);
    set(first, { kind: "hang" });
    set(second, { kind: "ok", percent: 15 });
    const pending = read();
    await vi.advanceTimersByTimeAsync(26_000);
    const limits = await pending;
    expect(of(limits, first)).toMatchObject({ stale: true, primary: { usedPercent: 40 } });
    expect(of(limits, second)).toMatchObject({ primary: { usedPercent: 15 } });
    expect(of(limits, second)?.stale).toBeUndefined();
  });

  it("keeps every account through offline, then reads fresh again once the network is back", async () => {
    later(5 * 60_000);
    set(first, { kind: "fail", message: "connect ENETUNREACH" });
    set(second, { kind: "fail", message: "fetch failed" });
    const offline = await read();
    expect(offline.map((limit) => [limit.accountId, limit.stale])).toEqual([
      [first.id, true],
      [second.id, true],
    ]);
    // Still offline on the next poll: no new read inside the short backoff, both stay listed.
    const waiting = await read();
    expect(waiting.map((limit) => limit.stale)).toEqual([true, true]);
    // Back online: the short network backoff (30 s) has passed, both read fresh.
    set(first, { kind: "ok", percent: 41 });
    set(second, { kind: "ok", percent: 11 });
    later(31_000);
    const online = await read();
    expect(of(online, first)).toMatchObject({ primary: { usedPercent: 41 } });
    expect(of(online, second)).toMatchObject({ primary: { usedPercent: 11 } });
    expect(online.some((limit) => limit.stale)).toBe(false);
  });

  it("answers parallel refreshes with every account, reading a hanging account only once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    later(5 * 60_000);
    set(first, { kind: "hang" });
    set(second, { kind: "ok", percent: 16 });
    const both = Promise.all([read(), read(), read()]);
    await vi.advanceTimersByTimeAsync(26_000);
    for (const limits of await both) {
      expect(limits.map((limit) => limit.accountId).sort()).toEqual([first.id, second.id].sort());
      expect(of(limits, first)?.stale).toBe(true);
    }
    expect(reads.get(first.id)).toBe(1);
  });

  it("gives the last known readings, marked stale, when the whole provider read runs out of time", () => {
    const kept = accounts.lastKnownUsage("codex");
    expect(kept.map((limit) => [limit.accountId, limit.stale, limit.primary?.usedPercent])).toEqual([
      [first.id, true, 40],
      [second.id, true, 10],
    ]);
  });

  it("lists an account with no reading yet as an offline placeholder after a network failure", async () => {
    const third = await runCauseEffect(store.create("codex"));
    if (!third) throw new Error("The store made no account.");
    set(third, { kind: "fail", message: "Usage read timed out." });
    later(5 * 60_000);
    await runCauseEffect(accounts.checkAll("codex"));
    await vi.waitFor(() =>
      expect((accounts.rows("codex", null, null) ?? []).find((row) => row.id === third.id)?.state).toBe("connected"),
    );
    later(5 * 60_000);
    const limits = await read();
    // Upstream's read-failed placeholder, marked stale: an older Team client gets neither (usage-read-failed-v1).
    expect(of(limits, third)).toMatchObject({ stale: true, readFailed: true, primary: null, secondary: null });
  });

  it("drops an account only when it is removed", async () => {
    await runCauseEffect(store.remove(second));
    later(5 * 60_000);
    const limits = await read();
    expect(limits.map((limit) => limit.accountId)).toEqual([first.id]);
  });
});

describe("fork: the usage read gate backs off on network failures and retries when the network is back", () => {
  // Each test starts a day after the last, so a read that worked in an earlier test is never "after" a failure.
  let day = 0;
  beforeEach(() => {
    day += 1;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + day * 86_400_000 });
  });
  afterEach(() => vi.useRealTimers());

  const failing = (message: string) => Effect.fail(new Error(message));
  const run = (gate: UsageReadGate, read: Effect.Effect<string, Error>) =>
    Effect.runPromise(gate.run({ read, kept: () => "kept" }).pipe(Effect.catch(() => Effect.succeed("failed"))));

  it("tells network failures and timeouts from provider refusals", () => {
    expect(isNetworkUsageFailure(new Error("Usage read timed out."))).toBe(true);
    expect(isNetworkUsageFailure({ cause: { code: "ENOTFOUND" } })).toBe(true);
    expect(isNetworkUsageFailure(new ProviderAccountFailed({ cause: new Error("fetch failed") }))).toBe(true);
    expect(isNetworkUsageFailure(new Error("HTTP 429 Too Many Requests"))).toBe(false);
    expect(isNetworkUsageFailure(new Error("Not signed in"))).toBe(false);
  });

  it("retries a network failure after 30 s, a refusal only after 5 min", async () => {
    const network = new UsageReadGate();
    const refused = new UsageReadGate();
    expect(await run(network, failing("socket hang up"))).toBe("failed");
    expect(await run(refused, failing("HTTP 429 Too Many Requests"))).toBe("failed");
    expect(network.offline).toBe(true);
    expect(refused.offline).toBe(false);
    vi.advanceTimersByTime(31_000);
    expect(await run(network, Effect.succeed("fresh"))).toBe("fresh");
    expect(await run(refused, Effect.succeed("fresh"))).toBe("kept");
  });

  it("reads again at once after another read worked (the network is back)", async () => {
    const offline = new UsageReadGate();
    const other = new UsageReadGate();
    expect(await run(offline, failing("connect ETIMEDOUT"))).toBe("failed");
    vi.advanceTimersByTime(1_000);
    expect(await run(offline, Effect.succeed("fresh"))).toBe("kept");
    expect(await run(other, Effect.succeed("other"))).toBe("other");
    vi.advanceTimersByTime(1);
    expect(await run(offline, Effect.succeed("fresh"))).toBe("fresh");
    expect(offline.failing).toBe(false);
  });
});
