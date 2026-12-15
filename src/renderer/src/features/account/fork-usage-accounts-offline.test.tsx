import {
  type AccountUsage,
  type AccountUsageLimit,
  type AgentProviderStatus,
  type HostProviderAccounts,
  keepLastKnownUsage,
} from "@openbot/contracts/ipc";
import { AccountUsageDetails } from "@openbot/ui/features/account/AccountUsageDetails";
import { accountUsageProviderRows, accountUsageStaleLabel } from "@openbot/ui/features/account/account-usage-view";
import { render, screen } from "@solidjs/testing-library";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostAccounts } from "../agents/host-provider-accounts";
import { createUsageRefreshPoll, usageRetryDelay } from "./usage-refresh-poll";

// Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): the Usage popover lost Elias's Claude
// hakifx91 account (and ChatGPT and Gemini ones) whenever its read failed or timed out, mostly on a Wi-Fi
// switch. A failed, timed-out, offline or parallel read now keeps every account listed with its last known
// reading and a quiet "Offline · updated 12m ago"; only a real sign-out or removal drops it.

const HAKI = "a90213a93931f58d2";
const OTHER = "a05bcf23b017f169f";
const MINUTE = 60_000;

function limit(accountId: string | undefined, percent: number, extra: Partial<AccountUsageLimit> = {}) {
  return {
    id: "claude",
    ...(accountId ? { accountId } : {}),
    primary: { usedPercent: percent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1_000) + 3_600 },
    secondary: { usedPercent: percent / 2, windowDurationMins: 10_080, resetsAt: null },
    readAt: Date.now() - 12 * MINUTE,
    ...extra,
  } satisfies AccountUsageLimit;
}

function claude(
  accounts: Array<[string, "connected" | "error" | "checking" | "signed-out"]>,
  state: AgentProviderStatus["state"] = "available",
): AgentProviderStatus {
  return {
    id: "claude",
    state,
    version: null,
    message: null,
    accounts: [
      { id: "default", label: null, email: "blikkogame@gmail.com", state: "connected", message: null },
      ...accounts.map(([id, accountState]) => ({
        id,
        label: null,
        email: id === HAKI ? "hakifx91@gmail.com" : "other@example.com",
        state: accountState,
        message: null,
      })),
    ],
  };
}

describe("fork: a new usage reading never drops an account", () => {
  it("keeps an account the read left out, marked stale with its last windows", () => {
    const before: AccountUsage = { limits: [limit(undefined, 22), limit(HAKI, 60)] };
    const next = keepLastKnownUsage(before, { limits: [limit(undefined, 23, { readAt: Date.now() })] });
    expect(next.limits.map((entry) => [entry.accountId, entry.stale, entry.primary?.usedPercent])).toEqual([
      [undefined, undefined, 23],
      [HAKI, true, 60],
    ]);
  });

  it("fills an offline placeholder with the last known windows", () => {
    const before: AccountUsage = { limits: [limit(HAKI, 60)] };
    const placeholder = { id: "claude", accountId: HAKI, primary: null, secondary: null, stale: true };
    const [kept] = keepLastKnownUsage(before, { limits: [placeholder] }).limits;
    expect(kept).toMatchObject({ accountId: HAKI, stale: true, primary: { usedPercent: 60 } });
  });

  it("fills a host's read-failed placeholder (no stale on the Team wire) with the last known windows", () => {
    const before: AccountUsage = { limits: [limit(undefined, 60)] };
    const failed = { id: "claude", primary: null, secondary: null, readFailed: true } as const;
    const [kept] = keepLastKnownUsage(before, { limits: [failed] }).limits;
    expect(kept).toMatchObject({ stale: true, primary: { usedPercent: 60 } });
    expect(kept?.readFailed).toBeUndefined();
    const [first] = keepLastKnownUsage(null, { limits: [failed] }).limits;
    expect(first).toEqual(failed);
  });

  it("takes a fresh reading as it is", () => {
    const before: AccountUsage = { limits: [limit(HAKI, 60, { stale: true })] };
    const [fresh] = keepLastKnownUsage(before, { limits: [limit(HAKI, 61)] }).limits;
    expect(fresh?.stale).toBeUndefined();
    expect(fresh?.primary?.usedPercent).toBe(61);
  });
});

describe("fork: the usage list keeps stale accounts until they are really gone", () => {
  const usage: AccountUsage = { limits: [limit(undefined, 22), limit(HAKI, 60, { stale: true })] };
  const names = (providers: AgentProviderStatus[]) =>
    accountUsageProviderRows(usage, providers).map((row) => [row.name, row.stale]);

  it("lists a stale account with its windows while it is connected, checking or in error", () => {
    for (const state of ["connected", "checking", "error"] as const)
      expect(names([claude([[HAKI, state]])])).toEqual([
        ["Claude · blikkogame@gmail.com", false],
        ["Claude · hakifx91@gmail.com", true],
      ]);
    const row = accountUsageProviderRows(usage, [claude([[HAKI, "connected"]])])[1];
    expect(row?.windows.map((window) => 100 - window.remainingPercent)).toEqual([60, 30]);
  });

  it("drops it on a real sign-out or removal", () => {
    expect(names([claude([[HAKI, "signed-out"]])])).toEqual([["Claude · blikkogame@gmail.com", false]]);
    expect(names([claude([[OTHER, "connected"]])]).map(([name]) => name)).not.toContain("Claude · hakifx91@gmail.com");
    expect(names([claude([[HAKI, "connected"]], "sign-in-required")])).toEqual([
      ["Claude · blikkogame@gmail.com", false],
    ]);
  });

  it("writes a quiet note with the age of the last reading", () => {
    const now = Date.now();
    expect(accountUsageStaleLabel({ readAt: now - 12 * MINUTE }, now)).toBe("Offline · updated 12m ago");
    expect(accountUsageStaleLabel({ readAt: now - 3 * 60 * MINUTE }, now)).toBe("Offline · updated 3h ago");
    expect(accountUsageStaleLabel({ readAt: null }, now)).toBe("Offline");
  });

  it("shows the stale account in the Usage card with its bars and the note", () => {
    const rows = accountUsageProviderRows(usage, [claude([[HAKI, "connected"]])]);
    render(() => (
      <AccountUsageDetails
        rows={rows}
        loading={false}
        error={null}
        refreshActive={false}
        refreshDisabled
        onRefresh={() => undefined}
        title={null}
      />
    ));
    expect(screen.getByText("Claude · hakifx91@gmail.com")).toBeTruthy();
    expect(screen.getByText("Offline · updated 12m ago")).toBeTruthy();
    expect(
      screen.getByRole("listitem", {
        name: /^Claude · hakifx91@gmail\.com, 5-hour 60% used, .*Weekly 30% used, Offline · updated 12m ago$/,
      }),
    ).toBeTruthy();
  });
});

describe("fork: host account usage keeps accounts across failed and parallel reads", () => {
  const host: HostProviderAccounts = { providers: [], agents: [] };

  it("keeps an account a later read left out, and lets the newest of two parallel reads win", async () => {
    const answers: Array<(usage: AccountUsage) => void> = [];
    let hostAccounts!: ReturnType<typeof createHostAccounts>;
    const dispose = createRoot((dispose) => {
      hostAccounts = createHostAccounts({
        serverId: () => "remote-1",
        accounts: async () => host,
        usage: () => new Promise<AccountUsage>((resolve) => answers.push(resolve)),
        hostSignalsChanges: () => false,
        connection: () => "online",
      });
      return dispose;
    });
    flush();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers[0]?.({ limits: [limit(HAKI, 60, { readAt: Date.now() }), limit(OTHER, 5, { readAt: Date.now() })] });
    await vi.waitFor(() => expect(hostAccounts.limits()).toHaveLength(2));

    // Two refreshes race; the older answers last and is ignored, the newer one lacks HAKI (its read timed out).
    const older = hostAccounts.refreshUsage();
    const newer = hostAccounts.refreshUsage();
    answers[2]?.({ limits: [limit(OTHER, 6, { readAt: Date.now() })] });
    await newer;
    answers[1]?.({ limits: [] });
    await older;
    expect(hostAccounts.limits().map((entry) => [entry.accountId, entry.stale, entry.primary?.usedPercent])).toEqual([
      [OTHER, undefined, 6],
      [HAKI, true, 60],
    ]);
    dispose();
  });
});

describe("fork: the usage poll retries a stale reading with backoff and when the network comes back", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("backs off 30 s, 60 s, 2 min, 4 min while stale, then keeps the 5 min pace once fresh", async () => {
    expect([1, 2, 3, 4, 5].map((failures) => usageRetryDelay(failures))).toEqual([
      30_000, 60_000, 120_000, 240_000, 240_000,
    ]);
    let fresh = false;
    const calls: number[] = [];
    const start = Date.now();
    const dispose = createRoot((dispose) => {
      createUsageRefreshPoll({
        target: () => "local",
        refreshAtStart: true,
        refresh: async () => {
          calls.push(Date.now() - start);
          return fresh;
        },
      });
      return dispose;
    });
    flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([0]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toEqual([0, 30_000]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([0, 30_000, 90_000]);
    fresh = true;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toEqual([0, 30_000, 90_000, 210_000]);
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(calls).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(MINUTE + 30_000);
    expect(calls).toHaveLength(5);
    dispose();
  });

  it("reads again 2 s after the network comes back", async () => {
    const calls: number[] = [];
    const start = Date.now();
    const [target] = createSignal("local");
    const dispose = createRoot((dispose) => {
      createUsageRefreshPoll({
        target,
        refreshAtStart: true,
        refreshWhenOnline: true,
        refresh: async () => {
          calls.push(Date.now() - start);
          return false;
        },
      });
      return dispose;
    });
    flush();
    await vi.advanceTimersByTimeAsync(10_000);
    window.dispatchEvent(new Event("offline"));
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toEqual([0, 12_000]);
    dispose();
  });
});
