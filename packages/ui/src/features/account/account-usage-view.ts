import {
  type AccountUsage,
  type AccountUsageLimit,
  type AccountUsageMoneyKind,
  type AccountUsageWindow,
  type AgentProviderId,
  agentProviderDescriptor,
  agentProviderName,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isAgentProvider,
  type ProviderAccountPool,
  type ProviderAccountStatus,
  showsAccountUsage,
} from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  type PlanLimitTone,
  planLimitWindowKind,
  reportedUsageWindows,
  usageLimitAccounts,
  usageRemainingPercent,
  usageTone,
} from "@openbot/team-client/plan-limits";
import { isPlanlessAccount, providerAccountName } from "../../components/provider-accounts";
import { currentText, type TextValue } from "../../text";

type UsageText = Pick<TextValue, "t" | "format">;

export type AccountUsageTone = PlanLimitTone;

export interface AccountUsageWindowRow {
  label: string;
  group?: { name: string; window: string };
  remainingPercent: number;
  tone: AccountUsageTone;
  durationMins: number | null;
  resetsAt: number | null;
  resetsAtLabel: string | null;
}

export interface AccountUsageMoneyRow {
  label: string;
  amount: string;
}

export interface AccountUsageProviderRow {
  provider: AgentProviderId;
  accountId: string | null;
  name: string;
  accountName?: string | undefined;
  pool?: "active" | "member" | "excluded" | undefined;
  remainingPercent: number | null;
  tone: AccountUsageTone;
  windows: AccountUsageWindowRow[];
  ringWindows: AccountUsageWindowRow[];
  money: AccountUsageMoneyRow[];
  reportsUsage: boolean;
  sharedQuotaWith: AgentProviderId | null;
  readFailed: boolean;
  verifyAccount: boolean;
  /** Fork: the last read failed (offline, timed out); `windows` are the last known ones, if any. */
  stale: boolean;
  /** Fork: when the shown reading was taken, in ms since 1970. */
  readAt: number | null;
}

interface UsageProvider {
  id: string;
  state: string;
  off?: boolean | undefined;
  apiKeyInUse?: boolean | undefined;
  accounts?: readonly ProviderAccountStatus[] | undefined;
  accountPool?: ProviderAccountPool | undefined;
}

/**
 * Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): a stale limit (its read failed) stays listed
 * until its account is really gone: removed, signed out, or its provider turned off or signed out. A network
 * error, timeout or offline state never removes it.
 */
function accountGone(limit: AccountUsageLimit, providers: readonly UsageProvider[] | undefined): boolean {
  const provider = providers?.find((candidate) => candidate.id === limit.id);
  if (!provider) return false;
  if (provider.off || provider.state === "sign-in-required" || provider.state === "not-installed") return true;
  const accountId = limit.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  if (accountId === DEFAULT_PROVIDER_ACCOUNT_ID && provider.apiKeyInUse) return true;
  if (!provider.accounts) return false;
  const account = provider.accounts.find((candidate) => candidate.id === accountId);
  if (!account) return accountId !== DEFAULT_PROVIDER_ACCOUNT_ID;
  return account.state === "signed-out";
}

export function accountUsageProviderRows(
  usage: AccountUsage | null,
  providers?: readonly UsageProvider[],
  text: UsageText = currentText(),
): AccountUsageProviderRow[] {
  const limitAccounts = usageLimitAccounts(usage);
  const providerInfo = (provider: AgentProviderId): UsageProvider | undefined => {
    const info = providers?.find((candidate) => candidate.id === provider);
    const accounts = info?.accounts ?? limitAccounts.find((row) => row.provider === provider)?.accounts;
    return accounts ? { id: provider, state: "available", ...info, accounts } : info;
  };
  const rows = new Map<string, AccountUsageProviderRow>();
  for (const limit of usage?.limits ?? []) {
    if (!isAgentProvider(limit.id) || (limit.stale === true && accountGone(limit, providers))) continue;
    const accountId = limit.accountId ?? null;
    rows.set(usageRowKey(limit.id, accountId), usageRow(limit.id, accountId, providerInfo(limit.id), limit, text));
  }
  for (const provider of providers ?? []) {
    if (!isAgentProvider(provider.id) || provider.state !== "available" || provider.id === "opencode") continue;
    const accounts = provider.accounts ?? [];
    const ids =
      accounts.length > 1
        ? accounts.flatMap((account) =>
            account.id === DEFAULT_PROVIDER_ACCOUNT_ID
              ? [null]
              : account.state === "connected" && !isPlanlessAccount(account.id, provider.id)
                ? [account.id]
                : [],
          )
        : [null];
    for (const accountId of ids) {
      if (!rows.has(usageRowKey(provider.id, accountId)))
        rows.set(
          usageRowKey(provider.id, accountId),
          usageRow(provider.id, accountId, providerInfo(provider.id), null, text),
        );
    }
  }
  const accountOrder = (row: AccountUsageProviderRow) =>
    providerInfo(row.provider)?.accounts?.findIndex(
      (account) => account.id === (row.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID),
    ) ?? -1;
  return [...rows.values()].sort(
    (left, right) =>
      agentProviderDescriptor(left.provider).pickerOrder - agentProviderDescriptor(right.provider).pickerOrder ||
      accountOrder(left) - accountOrder(right),
  );
}

function usageRowKey(provider: AgentProviderId, accountId: string | null): string {
  return `${provider}\u0000${accountId ?? ""}`;
}

export function accountUsageRowKey(row: AccountUsageProviderRow): string {
  return usageRowKey(row.provider, row.accountId);
}

export interface AccountUsagePaceChoice {
  shown: readonly string[];
  onChange: (key: string, shown: boolean) => void;
}

const MONEY_LABELS = {
  balance: "account.usage.money.balance",
  spentThisMonth: "account.usage.money.spentThisMonth",
} as const satisfies Record<AccountUsageMoneyKind, AppTextKey>;

export function accountUsageRowHasReading(row: AccountUsageProviderRow): boolean {
  return row.windows.length > 0 || row.money.length > 0;
}

function usageRow(
  provider: AgentProviderId,
  accountId: string | null,
  info: UsageProvider | undefined,
  limit: AccountUsageLimit | null,
  text: UsageText,
): AccountUsageProviderRow {
  const windowRow = (window: AccountUsageWindow, label: string): AccountUsageWindowRow => {
    const remainingPercent = usageRemainingPercent(window.usedPercent);
    return {
      label,
      remainingPercent,
      tone: usageTone(remainingPercent),
      durationMins: window.windowDurationMins,
      resetsAt: window.resetsAt,
      resetsAtLabel: formatUsageReset(window.resetsAt, text),
    };
  };
  const cursorTotal = provider === "cursor" ? limit?.tertiary : undefined;
  const reported = limit
    ? cursorTotal
      ? [cursorTotal, ...reportedUsageWindows({ primary: limit.primary, secondary: limit.secondary })]
      : reportedUsageWindows(limit)
    : [];
  const ownWindows = reported.map((window) =>
    windowRow(
      window,
      window === cursorTotal
        ? text.t("account.usage.window.total")
        : provider === "cursor" && (cursorTotal || (limit?.primary && limit.secondary))
          ? text.t(window === limit?.primary ? "account.usage.window.cursorModels" : "account.usage.window.otherModels")
          : usageWindowLabel(window.windowDurationMins, text),
    ),
  );
  const groups = limit?.groups ?? [];
  const windows =
    groups.length > 0
      ? groups.flatMap((group) => {
          const groupWindows = reportedUsageWindows(group);
          return groupWindows.map((window) => {
            const windowName = usageWindowLabel(window.windowDurationMins, text);
            const label =
              groupWindows.length > 1
                ? text.t("account.usage.window.group", { group: group.name, window: windowName })
                : group.name;
            return { ...windowRow(window, label), group: { name: group.name, window: windowName } };
          });
        })
      : ownWindows;
  const cursorSpent = ownWindows.filter(
    (_, index) => cursorTotal && reported[index] !== cursorTotal && (reported[index]?.usedPercent ?? 0) >= 100,
  );
  const ringWindows = cursorTotal
    ? cursorSpent.length
      ? cursorSpent
      : ownWindows.filter((_, index) => reported[index] === cursorTotal)
    : ownWindows.filter((_, index) => reported[index] !== limit?.tertiary);
  const binding = ringWindows.reduce<AccountUsageWindowRow | null>(
    (lowest, window) => (lowest === null || window.remainingPercent < lowest.remainingPercent ? window : lowest),
    null,
  );
  const remainingPercent = binding?.remainingPercent ?? null;
  const id = accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  const accounts = info?.accounts ?? [];
  const account = accounts.find((item) => item.id === id);
  const accountName = account ? providerAccountName(text.t, accounts, id) : undefined;
  const pool = info?.accountPool;
  const excluded = pool && (pool.leftOut.includes(id) || account?.usesApiKey || isPlanlessAccount(id, provider));
  return {
    provider,
    accountId,
    accountName,
    pool: !pool ? undefined : excluded ? "excluded" : pool.inUse === id ? "active" : "member",
    name:
      accounts.length > 1 && accountName
        ? `${agentProviderName(provider)} · ${accountName}`
        : agentProviderName(provider),
    remainingPercent,
    tone: usageTone(remainingPercent),
    windows,
    ringWindows,
    money: (limit?.money ?? []).map((money) => ({
      label: text.t(MONEY_LABELS[money.kind]),
      amount: text.format.number(money.amount, { style: "currency", currency: money.currency }),
    })),
    reportsUsage: showsAccountUsage(provider),
    sharedQuotaWith: limit?.sharedQuotaWith ?? null,
    readFailed: limit?.readFailed === true && windows.length === 0,
    verifyAccount: limit?.readFailedReason === "accountVerification" && windows.length === 0,
    stale: limit?.stale === true,
    readAt: limit?.readAt ?? null,
  };
}

export function usageWindowLabel(durationMins: number | null, text: UsageText = currentText()): string {
  const { t } = text;
  const window = planLimitWindowKind(durationMins);
  switch (window.kind) {
    case "limit":
      return t("account.usage.window.limit");
    case "weekly":
      return t("account.usage.window.weekly");
    case "monthly":
      return t("account.usage.window.monthly");
    case "daily":
      return t("account.usage.window.daily");
    case "fiveHour":
      return t("account.usage.window.fiveHour");
    case "hours":
      return t("account.usage.window.hours", { count: window.hours });
    case "minutes":
      return t("account.usage.window.minutes", { minutes: window.minutes });
  }
}

export function formatUsageReset(resetsAt: number | null, text: UsageText = currentText()): string | null {
  if (resetsAt === null) return null;
  const date = new Date(resetsAt * 1_000);
  if (Number.isNaN(date.getTime())) return null;
  return text.format.date(date, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatUsageResetIn(
  resetsAt: number | null,
  nowMs: number,
  text: UsageText = currentText(),
): string | null {
  if (resetsAt === null) return null;
  const remainingMs = resetsAt * 1_000 - nowMs;
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return null;
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  const days = Math.floor(totalMinutes / 1_440);
  const hours = Math.floor((totalMinutes % 1_440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return text.t("account.usage.resetIn.days", { days, hours });
  if (hours > 0) return text.t("account.usage.resetIn.hours", { hours, minutes });
  return text.t("account.usage.resetIn.minutes", { minutes });
}

export function accountUsageRowLabel(
  row: AccountUsageProviderRow,
  text: UsageText = currentText(),
  loading = false,
): string {
  const { t } = text;
  if (!row.reportsUsage) return t("account.usage.row.notReported", { name: row.name });
  if (row.stale && !accountUsageRowHasReading(row)) return t("account.usage.row.offline", { name: row.name });
  if (row.remainingPercent === null && !accountUsageRowHasReading(row))
    return t(loading ? "account.usage.row.loading" : "account.usage.row.unavailable", { name: row.name });
  const parts = [row.name];
  for (const window of row.windows) {
    parts.push(t("account.usage.row.windowUsed", { window: window.label, percent: 100 - window.remainingPercent }));
    if (window.resetsAtLabel) parts.push(t("account.usage.row.resets", { time: window.resetsAtLabel }));
  }
  if (row.stale) parts.push(accountUsageStaleLabel(row, Date.now(), text));
  for (const money of row.money) parts.push(t("account.usage.row.money", { ...money }));
  return parts.join(", ");
}

/** Fork: the quiet note of a stale row, "Offline · updated 12m ago". */
export function accountUsageStaleLabel(
  row: Pick<AccountUsageProviderRow, "readAt">,
  nowMs: number,
  text: UsageText = currentText(),
): string {
  const { t } = text;
  if (row.readAt === null) return t("account.usage.offline");
  const minutes = Math.max(0, Math.floor((nowMs - row.readAt) / 60_000));
  if (minutes < 1) return t("account.usage.offlineUpdatedNow");
  if (minutes < 60) return t("account.usage.offlineUpdatedMinutes", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("account.usage.offlineUpdatedHours", { hours });
  return t("account.usage.offlineUpdatedDays", { days: Math.floor(hours / 24) });
}
