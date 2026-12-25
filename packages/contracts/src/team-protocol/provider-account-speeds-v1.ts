import { isAgentProvider } from "../agent-providers";
import {
  type HostProviderAccountSpeeds,
  type HostProviderAccounts,
  isAccountModelSpeed,
  isProviderAccountId,
  MAX_PROVIDER_ACCOUNTS,
} from "../ipc-agent-status";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, empty, fields, list, type OptionalRouteCodec, string } from "./admin-wire";
import { PROVIDER_ACCOUNT_MODELS_LIMIT } from "./provider-account-models-v1";
import { PROVIDER_ACCOUNT_ID } from "./provider-accounts-v1";

export const PROVIDER_ACCOUNT_SPEEDS_CAPABILITY = "provider-account-speeds-v1";

export const PROVIDER_ACCOUNT_SPEEDS_ROUTES = {
  list: "/v1/admin/providers/accounts/speeds",
} as const;

const PROVIDER_LIMIT = 64;
const speed = fields({ id: string(160) }, { fastServiceTier: string(64), ultrafastServiceTier: string(64) });
const account = fields({ accountId: PROVIDER_ACCOUNT_ID, models: list(speed, PROVIDER_ACCOUNT_MODELS_LIMIT) });
const provider = fields({ provider: string(PROVIDER_LIMIT), accounts: list(account, MAX_PROVIDER_ACCOUNTS) });

export const PROVIDER_ACCOUNT_SPEEDS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [PROVIDER_ACCOUNT_SPEEDS_ROUTES.list, adminRoute(empty, fields({ providers: list(provider, PROVIDER_LIMIT) }))],
]);

export function withHostProviderAccountSpeeds(
  accounts: HostProviderAccounts,
  speeds: HostProviderAccountSpeeds,
): HostProviderAccounts {
  const byAccount = new Map(
    speeds.flatMap((row) =>
      row.accounts.map((entry) => [`${row.provider}\n${entry.accountId}`, entry.models] as const),
    ),
  );
  return {
    ...accounts,
    providers: accounts.providers.map((row) => ({
      ...row,
      accounts: row.accounts.map((entry) => {
        const modelSpeeds = byAccount.get(`${row.provider}\n${entry.id}`);
        return modelSpeeds?.length ? { ...entry, modelSpeeds } : entry;
      }),
    })),
  };
}

export function decodeHostProviderAccountSpeeds(value: unknown): HostProviderAccountSpeeds {
  const invalid = () => new Error("Invalid provider account speeds.");
  if (!isDynamicRecord(value) || !Array.isArray(value.providers)) throw invalid();
  return value.providers.flatMap((row: unknown) => {
    if (!isDynamicRecord(row) || !Array.isArray(row.accounts) || row.accounts.length > MAX_PROVIDER_ACCOUNTS)
      throw invalid();
    const accounts = row.accounts.map((entry: unknown) => {
      if (!isDynamicRecord(entry) || !isProviderAccountId(entry.accountId) || !Array.isArray(entry.models))
        throw invalid();
      return { accountId: entry.accountId, models: entry.models.filter(isAccountModelSpeed) };
    });
    return isAgentProvider(row.provider) ? [{ provider: row.provider, accounts }] : [];
  });
}
