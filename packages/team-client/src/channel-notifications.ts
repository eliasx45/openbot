import type {
  ChannelPreview,
  ChannelSideThread,
  ChannelStoppedWork,
  ChannelSummary,
  ClientAgentSummary,
  ServerNotificationLevel,
} from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import { type AgentNotificationChannel, agentNotificationLevel, plainPreview } from "./agent-notifications";

export interface ChannelNotificationContent {
  title: string;
  body: string;
  channelId: string;
  sideThreadId?: string;
  agentId: string;
}

export interface ChannelNotificationOptions {
  agents: readonly ClientAgentSummary[];
  translate: AppTranslate;
  level: ServerNotificationLevel;
  agentLevels: ReadonlyMap<string, ServerNotificationLevel> | null;
  redact: ((text: string) => string) | null;
  stopsSince: string | null;
  allows: ((agentId: string, channelId: string) => boolean) | null;
}

type SettledReply = ChannelPreview & { author: { kind: "agent"; id: string } };

function settledReply(channel: ChannelSummary): SettledReply | null {
  const last = channel.lastMessage;
  if ((channel.openTasks ?? channel.activeTasks) > 0 || last?.author?.kind !== "agent") return null;
  if (last.status !== "completed" && last.status !== "failed") return null;
  return { ...last, author: { kind: "agent", id: last.author.id } };
}

export function newChannelReplies(
  previous: readonly ChannelSummary[] | null,
  next: readonly ChannelSummary[],
): { channel: ChannelSummary; reply: SettledReply }[] {
  if (previous === null) return [];
  const before = new Map(previous.map((channel) => [channel.id, settledReply(channel)] as const));
  return next.flatMap((channel) => {
    if (channel.archived || channel.unreadCount === 0) return [];
    const reply = settledReply(channel);
    if (!reply) return [];
    const earlier = before.get(channel.id);
    if (earlier?.author.id === reply.author.id && earlier.at === reply.at) return [];
    return [{ channel, reply }];
  });
}

export function newChannelStops(
  previous: readonly ChannelSummary[] | null,
  next: readonly ChannelSummary[],
  stopsSince: string | null,
): { channel: ChannelSummary; stop: ChannelStoppedWork }[] {
  const before = new Map(previous?.map((channel) => [channel.id, channel.stoppedWork ?? []] as const));
  return next.flatMap((channel) => {
    if (channel.archived || !channel.stoppedWork) return [];
    const earlier = before.get(channel.id);
    return channel.stoppedWork
      .filter((stop) =>
        earlier === undefined
          ? stopsSince !== null && stop.at >= stopsSince
          : stop.at > (earlier.find((known) => known.agentId === stop.agentId)?.at ?? ""),
      )
      .map((stop) => ({ channel, stop }));
  });
}

export function channelReplyNotifications(
  previous: readonly ChannelSummary[] | null,
  next: readonly ChannelSummary[],
  options: ChannelNotificationOptions,
): ChannelNotificationContent[] {
  if (options.level !== "all") return [];
  const { translate } = options;
  const stops = newChannelStops(previous, next, options.stopsSince).map(({ channel, stop }) => ({
    channel,
    agentId: stop.agentId,
    body: translate("notification.workStopped"),
  }));
  const replies = newChannelReplies(previous, next).map(({ channel, reply }) => ({
    channel,
    agentId: reply.author.id,
    body:
      reply.status === "failed"
        ? translate("notification.failed")
        : (options.redact && plainPreview(options.redact(reply.text))) || translate("notification.channelMessage"),
  }));
  const notified = new Set<string>();
  return [...stops, ...replies].flatMap(({ channel, agentId, body }) => {
    const agent = options.agents.find((candidate) => candidate.id === agentId);
    if (!agent?.notifications || agentNotificationLevel(options.level, options.agentLevels, agentId) !== "all")
      return [];
    const parentId = channel.parentChannelId;
    if (notified.has(channel.id) || options.allows?.(agentId, parentId ?? channel.id) === false) return [];
    notified.add(channel.id);
    const title = translate("notification.channelTitle", { agent: agent.name, channel: channel.name });
    return [
      parentId
        ? { title, body, channelId: parentId, sideThreadId: channel.id, agentId }
        : { title, body, channelId: channel.id, agentId },
    ];
  });
}

export function channelForThread(
  channels: readonly ChannelSummary[],
  threadId: string | null,
): AgentNotificationChannel | null {
  if (threadId === null) return null;
  const channel = channels.find((candidate) => candidate.threads?.some((thread) => thread.threadId === threadId));
  return channel ? { id: channel.id, name: channel.name } : null;
}

export function eventChannelIn(
  channels: readonly ChannelSummary[],
  threadId: string | null,
): AgentNotificationChannel | null {
  const found = channelForThread(channels, threadId);
  const parentId = channels.find((channel) => channel.id === found?.id)?.parentChannelId;
  const parent = channels.find((channel) => channel.id === parentId);
  return found && parent ? { id: parent.id, name: parent.name, sideThreadId: found.id } : found;
}

export function withSideThreadSummaries(
  channels: readonly ChannelSummary[],
  sideThreads: readonly ChannelSideThread[],
): ChannelSummary[] {
  const parents = new Map(channels.map((channel) => [channel.id, channel] as const));
  return [
    ...channels,
    ...sideThreads.flatMap((thread) => {
      const parent = parents.get(thread.parentChannelId);
      return parent ? [sideThreadSummary(parent, thread)] : [];
    }),
  ];
}

export function sideThreadSummary(parent: ChannelSummary, thread: ChannelSideThread): ChannelSummary {
  const { id, parentChannelId, title, archived, createdAt } = thread;
  const { unreadCount, activeTasks, openTasks, stoppedWork, lastMessage, threads } = thread;
  return {
    ...parent,
    id,
    name: title,
    archived,
    createdAt,
    parentChannelId,
    unreadCount,
    activeTasks,
    openTasks,
    stoppedWork,
    lastMessage,
    threads,
  };
}
