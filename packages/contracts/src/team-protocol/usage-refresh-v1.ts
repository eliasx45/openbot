import { isDynamicRecord } from "../runtime-values";
import { adminRoute, boolean, fields, type OptionalRouteCodec, string } from "./admin-wire";

export const USAGE_REFRESH_CAPABILITY = "usage-refresh-v1";

export const USAGE_REFRESH_ROUTES = {
  refresh: "/v1/usage/refresh",
} as const;

export interface UsageRefreshResult {
  failed: boolean;
}

export function decodeUsageRefreshResult(value: unknown): UsageRefreshResult {
  if (!isDynamicRecord(value) || typeof value.failed !== "boolean") throw new Error("Invalid usage refresh result.");
  return { failed: value.failed };
}

const PROVIDER_LIMIT = 64;

export const USAGE_REFRESH_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [USAGE_REFRESH_ROUTES.refresh, adminRoute(fields({ provider: string(PROVIDER_LIMIT) }), fields({ failed: boolean }))],
]);
