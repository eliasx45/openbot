import { isDynamicRecord, isString, isValueArray } from "../runtime-values";
import { CHANNEL_THREADS_ROUTES } from "./channel-threads-v1";
import { CHANNEL_ROUTES } from "./channels-v1";
import { teamRoutePathname } from "./route-pathname";
import type { TeamProtocolV2Json } from "./webrtc-framing";

export const CHANNEL_STOPPED_WORK_CAPABILITY = "channel-stopped-work-v1";

const AGENT_LIMIT = 500;

function stop(value: unknown): TeamProtocolV2Json {
  if (
    !isDynamicRecord(value) ||
    !isString(value.agentId) ||
    !value.agentId.length ||
    value.agentId.length > 128 ||
    !isString(value.at) ||
    value.at.length > 80
  )
    throw new Error("Invalid channel stopped work.");
  return { agentId: value.agentId, at: value.at };
}

function stoppedWork(value: unknown): TeamProtocolV2Json {
  if (!isValueArray(value) || value.length > AGENT_LIMIT) throw new Error("Invalid channel stopped work.");
  return value.map(stop);
}

function withStoppedWork(projected: TeamProtocolV2Json[], source: unknown): TeamProtocolV2Json[] {
  if (!isValueArray(source)) return projected;
  return projected.map((summary, index) => {
    const original = source[index];
    if (!isDynamicRecord(summary) || !isDynamicRecord(original) || original.stoppedWork === undefined) return summary;
    return { ...summary, stoppedWork: stoppedWork(original.stoppedWork) };
  });
}

export function withChannelStoppedWork(
  path: string,
  projected: TeamProtocolV2Json,
  source: unknown,
): TeamProtocolV2Json {
  const pathname = teamRoutePathname(path);
  if (pathname === CHANNEL_ROUTES.list && Array.isArray(projected)) return withStoppedWork(projected, source);
  if (pathname !== CHANNEL_THREADS_ROUTES.list || !isDynamicRecord(projected) || !isDynamicRecord(source))
    return projected;
  return Array.isArray(projected.threads)
    ? { ...projected, threads: withStoppedWork(projected.threads, source.threads) }
    : projected;
}
