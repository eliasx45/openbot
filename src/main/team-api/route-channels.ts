import { readFile } from "node:fs/promises";
import { isAvatarMimeType, isValidAvatarImage } from "@openbot/contracts/avatar-images";
import { AVATAR_IMAGE_LIMITS, INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  CHANNEL_CHATS_CAPABILITY,
  CHANNEL_DELETE_CAPABILITY,
  CHANNEL_TASK_CANCEL_CAPABILITY,
  type ChannelAccessLevel,
  type ChannelCommand,
  type ChannelMessage,
  type ChannelPreview,
  type ChannelSummary,
  type ChannelTask,
  type ChannelTaskWait,
  canAdministerServer,
  type TeamRole,
  channelAccessRank,
  channelPageTasks,
  isReleasedRoutineSchedule,
  parseChannelCommand,
  parseChannelRead,
  settingLinkEvent,
} from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import {
  CHANNEL_PICTURE_CAPABILITY,
  CHANNEL_PICTURE_ROUTES,
} from "@openbot/contracts/team-protocol/channel-picture-v1";
import { CHANNEL_TASK_STARTS_CAPABILITY } from "@openbot/contracts/team-protocol/channel-task-starts-v1";
import { CHANNEL_ROUTES, channelRequest, isChannelSettingsRoute } from "@openbot/contracts/team-protocol/channels-v1";
import {
  CHANNEL_PAGE_TASKS_CAPABILITY,
  CHANNEL_SEEN_SUBTASKS_CAPABILITY,
  CHANNEL_TASK_WAITS_CAPABILITY,
  CHANNEL_TASK_WAITS_V2_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { SETTING_LINK_MARKERS_CAPABILITY } from "@openbot/contracts/team-protocol/setting-link-markers-v1";
import { sourceText } from "@openbot/i18n/source";
import type { ChannelService } from "../../backend/channel-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import {
  parseCreateChannelMemory,
  parseCreateChannelRoutine,
  parseDeleteChannelMemory,
  parseDeleteChannelRoutine,
  parseListChannelRoutineRuns,
  parseTestChannelRoutine,
  parseUpdateChannelMemory,
  parseUpdateChannelRoutine,
} from "../ipc/agent-inputs";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import {
  messageTextCut,
  readBinary,
  readJson,
  requireAgentLevel,
  requireReleasedSchedule,
  stringField,
  WEBRTC_FRAME_BODY_BUDGET,
} from "./request-helpers";

export type ChannelSettingsAgents = Pick<
  TeamApiAgents,
  | "listChannelMemories"
  | "createChannelMemory"
  | "updateChannelMemory"
  | "deleteChannelMemory"
  | "clearChannelMemories"
  | "listChannelRoutines"
  | "createChannelRoutine"
  | "updateChannelRoutine"
  | "deleteChannelRoutine"
  | "testChannelRoutine"
  | "listChannelRoutineRuns"
>;

const DEFAULT_CHANNEL_PAGE_LIMIT = 100;
const REMOTE_INITIAL_CHANNEL_PAGE_LIMIT = 24;

function firstChannelPageLimit(messagesAfterRead: number): number {
  return Math.min(DEFAULT_CHANNEL_PAGE_LIMIT, Math.max(REMOTE_INITIAL_CHANNEL_PAGE_LIMIT, messagesAfterRead + 1));
}

export async function routeChannels(
  context: TeamApiRequestContext,
  channels: ChannelService | undefined,
  agents: ChannelSettingsAgents,
  hiddenAgentIds: ReadonlySet<string> = new Set(),
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json, empty } = context;
  const list = method === "GET" && url.pathname === CHANNEL_ROUTES.list;
  const read = method === "POST" && url.pathname === CHANNEL_ROUTES.read;
  const command = method === "POST" && url.pathname === CHANNEL_ROUTES.command;
  const remove = method === "POST" && url.pathname === CHANNEL_ROUTES.delete;
  const settings = method === "POST" && isChannelSettingsRoute(url.pathname);
  const image =
    (method === "GET" || method === "PUT" || method === "DELETE") &&
    url.pathname === CHANNEL_PICTURE_ROUTES.image &&
    capabilities.has(CHANNEL_PICTURE_CAPABILITY);
  if (!list && !read && !command && !remove && !settings && !image) return "unmatched";
  if (!channels || !capabilities.has(CHANNEL_CHATS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.channelsUnsupported"));
  // Fork (docs/fork/FEATURES.md #107): a member reaches a channel through its channel level, not its agents.
  const channelHiddenAgentIds: ReadonlySet<string> = canAdministerServer(member.role) ? new Set() : hiddenAgentIds;
  if (image) return routeChannelImage(context, channels);
  if (list)
    return json(
      200,
      visiblePeerChannels(channels, member.id, (id) => context.channelLevel(id) !== "none"),
    );
  if (read) {
    const input = parseChannelRead(channelRequest(url.pathname, await readJson(request)));
    requireVisibleChannel(context, channels, input.channelId);
    return json(
      200,
      channelReadPage(channels, input.channelId, input.beforeSequence, {
        capabilities,
        hiddenAgentIds,
        channelHiddenAgentIds,
        seesChannel: (id) => context.channelLevel(id) !== "none",
        memberId: member.id,
      }),
    );
  }
  if (remove) {
    if (!capabilities.has(CHANNEL_DELETE_CAPABILITY))
      throw new HttpError(400, sourceText("error.team.channelDeleteUnsupported"));
    if (!canAdministerServer(member.role))
      throw new HttpError(403, sourceText("error.team.membersCannotDeleteChannels"));
    const body = await readJson(request);
    await runCauseEffect(channels.deleteChannel(channelId(body)));
    return empty(204);
  }
  if (settings) return routeChannelSettings(context, agents, channels);
  const input = parseChannelCommand(await readJson(request));
  requireVisibleChannel(context, channels, input.channelId, input.type === "read" ? "view" : "chat");
  if (input.type === "archive" && !canAdministerServer(member.role))
    throw new HttpError(403, sourceText("error.team.membersCannotArchiveChannels"));
  if (input.type === "restore" && !canAdministerServer(member.role))
    throw new HttpError(403, sourceText("error.team.membersCannotRestoreChannels"));
  if (input.type === "save") requireChannelAdmin(context);
  if (input.type === "cancel" && !capabilities.has(CHANNEL_TASK_CANCEL_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.channelTaskCancelUnsupported"));
  if (input.type === "save") requireChatForAddedAgents(context, input, channels, hiddenAgentIds);
  const channel = await runCauseEffect(
    channels.command(input, { id: member.id, name: member.name ?? "Team member" }, (queued) =>
      keepLongInstructions(keepHiddenMembers(queued, channels, hiddenAgentIds), channels),
    ),
  );
  if (input.type === "send") context.sentMessage(input.operationId);
  return json(200, peerChannel(channel));
}

export function channelReadPage(
  channels: Pick<ChannelService, "store" | "taskWaits" | "startingTaskIds">,
  channelId: string,
  beforeSequence: number | undefined,
  viewer: {
    capabilities: ReadonlySet<string>;
    hiddenAgentIds: ReadonlySet<string>;
    channelHiddenAgentIds: ReadonlySet<string>;
    /** Fork (docs/fork/FEATURES.md #107): the request's channel levels decide which waits a member sees. */
    seesChannel?: (channelId: string) => boolean;
    memberId?: string;
  },
) {
  const { capabilities, hiddenAgentIds, channelHiddenAgentIds, memberId } = viewer;
  const sees =
    viewer.seesChannel ?? ((id: string) => seesChannel(channels.store.get(id).members, channelHiddenAgentIds));
  const seenSubtasks = capabilities.has(CHANNEL_SEEN_SUBTASKS_CAPABILITY);
  const taskWaits = capabilities.has(CHANNEL_TASK_WAITS_CAPABILITY) && beforeSequence === undefined;
  const taskStarts = capabilities.has(CHANNEL_TASK_STARTS_CAPABILITY) && beforeSequence === undefined;
  const settingLinks = capabilities.has(SETTING_LINK_MARKERS_CAPABILITY);
  const pageTasksOnly = capabilities.has(CHANNEL_PAGE_TASKS_CAPABILITY);
  const initialLimit =
    beforeSequence === undefined && memberId !== undefined
      ? firstChannelPageLimit(channels.store.messagesAfterRead(channelId, memberId, DEFAULT_CHANNEL_PAGE_LIMIT))
      : DEFAULT_CHANNEL_PAGE_LIMIT;
  const newest = channels.store.pageWithoutExtent(channelId, beforeSequence, initialLimit);
  const tasks =
    seenSubtasks && beforeSequence === undefined
      ? channels.store.withSeenDependencies(channelId, newest.tasks)
      : newest.tasks;
  const waits = taskWaits
    ? visibleWaits(
        sees,
        channels.taskWaits(channelId, newest.tasks),
        hiddenAgentIds,
        capabilities.has(CHANNEL_TASK_WAITS_V2_CAPABILITY),
        taskStarts,
      )
    : [];
  const starting = taskStarts
    ? channels
        .startingTaskIds(channelId, newest.tasks)
        .filter((taskId) =>
          newest.tasks.some((task) => task.id === taskId && !hiddenAgentIds.has(task.ownerAgentId ?? "")),
        )
    : [];
  const withWaits = <Page extends { tasks: ChannelTask[] }>(
    value: Page,
  ): Page & { waits?: ChannelTaskWait[]; startingTaskIds?: string[] } => {
    const kept = waits.filter((wait) => value.tasks.some((task) => task.id === wait.taskId));
    const startingTaskIds = starting.filter((taskId) => value.tasks.some((task) => task.id === taskId));
    return {
      ...value,
      ...(kept.length ? { waits: kept } : {}),
      ...(startingTaskIds.length ? { startingTaskIds } : {}),
    };
  };
  for (let limit = initialLimit; ; limit = Math.floor(limit / 2)) {
    const messages = newest.messages.slice(-limit);
    const hasOlder = newest.olderCursor !== null || newest.messages.length > limit;
    const olderCursor = hasOlder ? (messages[0]?.sequence ?? null) : null;
    const shown = messages.filter((item) => shownChannelMessage(item, hiddenAgentIds, settingLinks));
    const base = {
      ...newest,
      tasks: pageTasksOnly ? channelPageTasks(tasks, shown) : tasks,
      olderCursor,
      channel: peerChannel(newest.channel),
      messages: shown,
    };
    let extent: { olderCount: number; oldestAt?: string } | undefined;
    const sized = <Page extends typeof base>(value: Page) => {
      if (olderCursor !== null) extent ??= channels.store.olderExtent(channelId, olderCursor);
      const page = extent ? { ...value, ...extent } : value;
      return { body: page, bytes: Buffer.byteLength(JSON.stringify(page)) };
    };
    let body = withWaits(base);
    let bytes = Buffer.byteLength(JSON.stringify(body));
    if (bytes <= WEBRTC_FRAME_BODY_BUDGET) ({ body, bytes } = sized(body));
    if (bytes > WEBRTC_FRAME_BODY_BUDGET) {
      body = withWaits({ ...base, tasks: channelPageTasks(base.tasks, base.messages) });
      bytes = Buffer.byteLength(JSON.stringify(body));
      if (bytes <= WEBRTC_FRAME_BODY_BUDGET || limit === 1) ({ body, bytes } = sized(body));
    }
    if (bytes <= WEBRTC_FRAME_BODY_BUDGET) return body;
    if (limit === 1) {
      const cut = messageTextCut(
        body.messages.map((item) => item.message),
        bytes - WEBRTC_FRAME_BODY_BUDGET,
      );
      return { ...body, messages: body.messages.map((item) => ({ ...item, message: cut(item.message) })) };
    }
  }
}

// Fork (docs/fork/FEATURES.md #107): the channel list of a member follows their channel levels, as the HTTP list.
export function visiblePeerChannels(
  channels: Pick<ChannelService, "store">,
  memberId: string,
  sees: (channelId: string) => boolean,
) {
  return channels.store
    .list(memberId)
    .filter((channel) => sees(channel.id))
    .map(peerChannel);
}

export function visiblePeerChannelsByIds(
  channels: Pick<ChannelService, "store">,
  member: { id: string; role: TeamRole | null },
  hiddenAgentIds: ReadonlySet<string>,
  channelIds: readonly string[],
  sees?: (channelId: string) => boolean,
) {
  const hidden = channelHiddenAgentIdsOf(member, hiddenAgentIds);
  return visibleOf(channels.store, channels.store.summaries(member.id, channelIds, hidden), hidden, sees);
}

function channelHiddenAgentIdsOf(
  member: { role: TeamRole | null },
  hiddenAgentIds: ReadonlySet<string>,
): ReadonlySet<string> {
  return canAdministerServer(member.role) ? new Set() : hiddenAgentIds;
}

function visibleOf(
  store: ChannelService["store"],
  summaries: readonly ChannelSummary[],
  channelHiddenAgentIds: ReadonlySet<string>,
  sees?: (channelId: string) => boolean,
) {
  return summaries
    .filter((channel) => (sees ? sees(channel.id) : seesChannel(channel.members, channelHiddenAgentIds)))
    .map((channel) =>
      peerChannel(
        withVisiblePreview(channel, channelHiddenAgentIds, (channelId, agentIds) =>
          store.latestPreviewWithoutAgents(channelId, agentIds),
        ),
      ),
    );
}

export function withVisiblePreview(
  summary: ChannelSummary,
  hiddenAgentIds: ReadonlySet<string>,
  latestPreview: (channelId: string, hiddenAgentIds: ReadonlySet<string>) => ChannelPreview | null,
): ChannelSummary {
  const author = summary.lastMessage?.author;
  if (author?.kind !== "agent" || !hiddenAgentIds.has(author.id)) return summary;
  return { ...summary, lastMessage: latestPreview(summary.id, hiddenAgentIds) };
}

export function seesChannel(members: readonly { agentId: string }[], hiddenAgentIds: ReadonlySet<string>): boolean {
  return members.length === 0 || members.some((item) => !hiddenAgentIds.has(item.agentId));
}

function visibleWaits(
  seesChannel: (channelId: string) => boolean,
  waits: readonly ChannelTaskWait[],
  hiddenAgentIds: ReadonlySet<string>,
  blockers: boolean,
  agentWorking: boolean,
): ChannelTaskWait[] {
  return waits.flatMap((wait): ChannelTaskWait[] => {
    if (hiddenAgentIds.has(wait.agentId)) return [];
    if (wait.reason === "agent-working") return agentWorking ? [wait] : [];
    if (wait.reason === "agent-busy") {
      if (seesChannel(wait.channelId)) return [wait];
      return agentWorking ? [{ taskId: wait.taskId, agentId: wait.agentId, reason: "agent-working" }] : [];
    }
    if (wait.reason === "channel-full") {
      const { workingAgentIds, ...rest } = wait;
      const working = workingAgentIds?.filter((id) => !hiddenAgentIds.has(id)) ?? [];
      return [blockers && working.length ? { ...rest, workingAgentIds: working } : rest];
    }
    if (!blockers) return [];
    const { holderAgentId, ...rest } = wait;
    return [holderAgentId && !hiddenAgentIds.has(holderAgentId) ? wait : rest];
  });
}

// Fork (docs/fork/FEATURES.md #107): a member reaches a channel through its channel level, not its agents.
export function requireVisibleChannel(
  context: Pick<TeamApiRequestContext, "channelLevel">,
  channels: Pick<ChannelService, "store">,
  channelId: string,
  required: Exclude<ChannelAccessLevel, "none"> = "view",
): void {
  if (!channels.store.exists(channelId)) return;
  const level = context.channelLevel(channelId);
  if (level === "none") throw new HttpError(404, sourceText("error.backend.channelNotFound"));
  if (channelAccessRank(level) < channelAccessRank(required))
    throw new HttpError(403, sourceText("error.team.channelViewOnly"));
}

export function requireChannelAdmin(context: Pick<TeamApiRequestContext, "member">): void {
  if (!canAdministerServer(context.member.role))
    throw new HttpError(403, sourceText("error.team.channelSettingsAdminOnly"));
}

function hiddenAuthor(message: ChannelMessage, hiddenAgentIds: ReadonlySet<string>): boolean {
  return message.author.kind === "agent" && hiddenAgentIds.has(message.author.id);
}

export function shownChannelMessage(
  item: ChannelMessage,
  hiddenAgentIds: ReadonlySet<string>,
  settingLinks: boolean,
): boolean {
  return !hiddenAuthor(item, hiddenAgentIds) && (settingLinks || settingLinkEvent(item.message) === null);
}

function keepHiddenMembers(
  input: ChannelCommand,
  channels: ChannelService,
  hiddenAgentIds: ReadonlySet<string>,
): ChannelCommand {
  if (input.type !== "save" || hiddenAgentIds.size === 0 || !channels.store.exists(input.channelId)) return input;
  const stored = channels.store.get(input.channelId);
  const named = new Set(input.draft.members.map((item) => item.agentId));
  const kept = stored.members.filter((item) => hiddenAgentIds.has(item.agentId) && !named.has(item.agentId));
  const leadAgentId =
    input.draft.leadAgentId === null && stored.leadAgentId !== null && hiddenAgentIds.has(stored.leadAgentId)
      ? stored.leadAgentId
      : input.draft.leadAgentId;
  if (kept.length === 0 && leadAgentId === input.draft.leadAgentId) return input;
  return { ...input, draft: { ...input.draft, members: [...input.draft.members, ...kept], leadAgentId } };
}

function peerInstructions(text: string): string {
  if (text.length <= INPUT_LIMITS.agentDescription) return text;
  const cut = text.slice(0, INPUT_LIMITS.agentDescription);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

export function peerChannel<T extends { instructions: string }>(channel: T): T {
  const instructions = peerInstructions(channel.instructions);
  return instructions === channel.instructions ? channel : { ...channel, instructions };
}

function keepLongInstructions(input: ChannelCommand, channels: ChannelService): ChannelCommand {
  if (input.type !== "save" || !channels.store.exists(input.channelId)) return input;
  const stored = channels.store.get(input.channelId).instructions;
  if (stored.length <= INPUT_LIMITS.agentDescription || input.draft.instructions !== peerInstructions(stored))
    return input;
  return { ...input, draft: { ...input.draft, instructions: stored } };
}

function requireChatForAddedAgents(
  context: TeamApiRequestContext,
  input: Extract<ChannelCommand, { type: "save" }>,
  channels: ChannelService,
  hiddenAgentIds: ReadonlySet<string>,
): void {
  const stored = new Set(
    channels.store.exists(input.channelId)
      ? channels.store.get(input.channelId).members.map((item) => item.agentId)
      : [],
  );
  for (const { agentId } of input.draft.members) {
    if (stored.has(agentId)) continue;
    if (hiddenAgentIds.has(agentId)) throw new HttpError(404, sourceText("error.team.agentNotFound"));
    requireAgentLevel(context, agentId, "chat");
  }
}

const CHANNEL_SETTINGS_READS: ReadonlySet<string> = new Set([
  CHANNEL_ROUTES.memories,
  CHANNEL_ROUTES.routines,
  CHANNEL_ROUTES.routineRuns,
]);

async function routeChannelSettings(
  context: TeamApiRequestContext,
  agents: ChannelSettingsAgents,
  channels: ChannelService,
): Promise<RouteOutcome> {
  const { url, request, json, empty } = context;
  const body = await readJson(request);
  requireVisibleChannel(context, channels, channelId(body));
  if (!CHANNEL_SETTINGS_READS.has(url.pathname)) requireChannelAdmin(context);
  switch (url.pathname) {
    case CHANNEL_ROUTES.memories:
      return json(200, agents.listChannelMemories(channelId(body)));
    case CHANNEL_ROUTES.memoryCreate:
      return json(201, agents.createChannelMemory(parseCreateChannelMemory(body)));
    case CHANNEL_ROUTES.memoryUpdate:
      return json(200, agents.updateChannelMemory(parseUpdateChannelMemory(body)));
    case CHANNEL_ROUTES.memoryDelete:
      agents.deleteChannelMemory(parseDeleteChannelMemory(body));
      return empty(204);
    case CHANNEL_ROUTES.memoryClear:
      agents.clearChannelMemories(channelId(body));
      return empty(204);
    case CHANNEL_ROUTES.routines:
      return json(
        200,
        agents
          .listChannelRoutines(channelId(body))
          .filter((routine) => isReleasedRoutineSchedule(routine.trigger.schedule)),
      );
    case CHANNEL_ROUTES.routineCreate: {
      const input = parseCreateChannelRoutine(body);
      requireReleasedSchedule(input.schedule);
      return json(201, agents.createChannelRoutine(input));
    }
    case CHANNEL_ROUTES.routineUpdate: {
      const input = parseUpdateChannelRoutine(body);
      requireReleasedSchedule(input.schedule);
      const hidden = agents
        .listChannelRoutines(input.channelId)
        .some((routine) => routine.id === input.routineId && !isReleasedRoutineSchedule(routine.trigger.schedule));
      if (hidden) throw new HttpError(404, sourceText("error.backend.routineGone"));
      return json(200, agents.updateChannelRoutine(input));
    }
    case CHANNEL_ROUTES.routineDelete:
      agents.deleteChannelRoutine(parseDeleteChannelRoutine(body));
      return empty(204);
    case CHANNEL_ROUTES.routineTest:
      return json(201, await runCauseEffect(agents.testChannelRoutine(parseTestChannelRoutine(body))));
    default:
      return json(200, agents.listChannelRoutineRuns(parseListChannelRoutineRuns(body)));
  }
}

async function routeChannelImage(context: TeamApiRequestContext, channels: ChannelService): Promise<RouteOutcome> {
  const { method, url, request, response, json } = context;
  const id = url.searchParams.get("channelId") ?? "";
  if (!id || id.length > INPUT_LIMITS.identifier) throw new HttpError(400, "channelId is required.");
  if (!channels.store.exists(id)) throw new HttpError(404, sourceText("error.backend.channelNotFound"));
  requireVisibleChannel(context, channels, id);
  if (method !== "GET") requireChannelAdmin(context);
  if (method === "GET") {
    const file = channels.images.resolve(channels.store.get(id));
    if (!file || file.version !== url.searchParams.get("v"))
      throw new HttpError(404, sourceText("error.team.avatarNotFound"));
    const bytes = await readFile(file.path);
    response.writeHead(200, {
      "Content-Type": file.mimeType,
      "Content-Length": String(bytes.length),
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(bytes);
    return "handled";
  }
  if (method === "DELETE") return json(200, peerChannel(await runCauseEffect(channels.setImage(id, null))));
  const mimeType = request.headers["content-type"]?.split(";", 1)[0]?.trim() ?? "";
  if (!isAvatarMimeType(mimeType)) throw new HttpError(415, sourceText("error.team.avatarType"));
  const bytes = await readBinary(request, AVATAR_IMAGE_LIMITS.storedBytes);
  if (!isValidAvatarImage(mimeType, bytes)) throw new HttpError(400, sourceText("error.team.logoInvalid"));
  return json(200, peerChannel(await runCauseEffect(channels.setImage(id, { mimeType, bytes }))));
}

function channelId(body: DynamicRecord): string {
  return stringField(body, "channelId");
}
