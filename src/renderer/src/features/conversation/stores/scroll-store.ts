import { createScrollFades } from "@openbot/ui/components/createScrollFades";
import type { AgentMessage } from "@openbot/ui/data";
import type {
  ActivityGroupMarkerModel,
  RoutineRunToggleMarkerModel,
} from "@openbot/ui/features/conversation/ChatActionMarker";
import { groupedMessageIds, groupRoutineCards } from "@openbot/ui/features/conversation/chat-grouping";
import {
  calculateChatScrollMargin,
  chatHistoryBoundaryReached,
  createChatRowSizeCache,
  createChatVirtualizer,
} from "@openbot/ui/features/conversation/createChatVirtualizer";
import { answersAbovePlacedFiles, placeFilesBelowAnswers } from "@openbot/ui/features/conversation/file-rows";
import { scrollToLatestMessage } from "@openbot/ui/features/conversation/MessageNavigation";
import { prefetchMermaidDiagrams } from "@openbot/ui/features/conversation/mermaid-prefetch";
import {
  anchorNewMessages,
  countableTimelineMessage,
  type NewMessageTally,
  silentAgentAnswer,
  tallyNewMessages,
} from "@openbot/ui/features/conversation/new-message-tally";
import { warmChatPictures } from "@openbot/ui/features/conversation/recent-chat-images";
import {
  scrollToUnreadBoundary,
  unreadMessagesDividerIsVisible,
} from "@openbot/ui/features/conversation/UnreadMessages";
import { currentText } from "@openbot/ui/text";
import type { VirtualItem } from "@tanstack/virtual-core";
import { type Accessor, createEffect, createMemo, createSignal, mapArray, onCleanup, untrack } from "solid-js";
import { useShowAcpNotes } from "../../../acp-notes-preference";
import { actionToast } from "../../../action-toast";
import { foldActivityRows } from "../activity-group-timeline";
import {
  groupAgentMessageMarkers,
  groupMeetTranscripts,
  isMeetSpeech,
  markOpenAgentMessages,
  teammateTurnAnswers,
} from "../agent-message-timeline";
import { conversationRuntime } from "../conversation-runtime";
import type { ConversationProps, ConversationTarget } from "../conversation-types";
import { summarizeHostedSiteMessages } from "../hosted-site-timeline";
import { playLatestArrival } from "../latest-arrival";
import {
  agentChatUpdate,
  createNarrationRows,
  type NarrationItemFilter,
  placeTurnRowsByTime,
  placeUpdatesAfterSteers,
  progressOrVisualUpdate,
  questionContextRows,
  visualUpdate,
} from "../narration-rows";
import { createPlacedPages } from "../placed-pages";
import {
  expandRoutineRunGroups,
  groupRoutineRunMarkers,
  placeRoutineRunTurns,
  quietRunStepsRow,
  type RoutineRunOpenState,
  routineRunToggleKey,
  routineRunTurnMessages,
  summarizeRoutineRunMessages,
} from "../routine-run-timeline";
import { groupSkillInstallMarkers } from "../skill-install-timeline";
import { reuseRows, sameItems, sameMap, sameSet } from "../timeline-identity";
import { isTurnAnswer, turnAnswers } from "../turn-steps";
import { createTurnStreamHold, heldWhileWritten } from "../turn-stream-hold";
import { conversationOwnerId } from "./composer-store";

const PROMPT_SEND_HOLD_MS = 2000;
const THINKING_ROW_SETTLE_MS = 350;
const LATEST_REST_MS = 1500;
const NO_ROWS: readonly AgentMessage[] = [];
const chatRowSizeCache = createChatRowSizeCache();

interface ThinkingPart {
  narration: Accessor<readonly AgentMessage[]>;
  rows: Accessor<readonly AgentMessage[]>;
  hasSteps: Accessor<boolean>;
}
const UNREAD_DIVIDER_DRAW_FRAMES = 4;

interface ScrollElements {
  scrollElement: () => HTMLDivElement | undefined;
  virtualRoot: () => HTMLDivElement | undefined;
  unreadMessagesDivider: () => HTMLDivElement | undefined;
}

interface ScrollStickyState {
  getStickToLatest: () => boolean;
  setStickToLatest: (value: boolean) => void;
  getCurrentUnreadCount: () => number;
  followLatest: (element: HTMLDivElement) => void;
  /** Fork (docs/fork/FEATURES.md #165): the row (and how far into it) a chat opens at when the reader left it higher up. */
  openAt?: () => { index: number; offset: number } | undefined;
  openedAt?: () => void;
  /** Fork (hyper-smooth): re-places a new reply at its start instead of a kept-view restore. */
  placesView?: (element: HTMLDivElement) => boolean;
  /** Fork (perf-scroll): the reader drags the scrollbar's thumb (no older page is asked for ahead then). */
  readerDragging?: () => boolean;
  /** Fork (perf-streaming): how far below their place a growth slide draws the rows (px). */
  drawnBelowBy?: () => number;
}

export interface ScrollStoreDeps {
  props: ConversationProps;
  markingRead: () => boolean;
  setMarkingRead: (reading: boolean) => void;
  setComposerError: (error: string | null, targetOverride?: ConversationTarget) => void;
  pendingMessages: () => AgentMessage[];
  arrivalPlacedSendIds: () => ReadonlySet<string>;
  ownSendTimes: () => ReadonlyMap<string, number>;
  handedOverRowKeys: () => ReadonlyMap<string, string>;
  questionTurnId?: () => string | undefined;
  elements: ScrollElements;
  sticky: ScrollStickyState;
  drawsAllRows: () => boolean;
  /** The chat opens (a switch): its rows in view are drawn and measured in the switch's task. */
  opening: () => boolean;
  keepsLoadedRows: () => boolean;
}

const ROW_ARRIVALS_SLACK = 200;

export function createScrollStore(deps: ScrollStoreDeps) {
  const scrollFades = createScrollFades();
  const [virtualScrollMargin, setVirtualScrollMargin] = createSignal(0);
  const [showScrollToLatest, setShowScrollToLatest] = createSignal(false);
  const [latestScrollAt, setLatestScrollAt] = createSignal<number | null>(null);
  const [atHistoryBoundary, setAtHistoryBoundary] = createSignal(false);
  const [unreadDividerVisible, setUnreadDividerVisible] = createSignal<boolean>();
  const [newMessageCount, setNewMessageCount] = createSignal(0);
  const [usedPageIds, setUsedPageIds] = createSignal<ReadonlySet<string>>(new Set());
  let unreadVisibilityFrame: number | undefined;
  let firstRenderedIndex = 0;
  let newMessages: NewMessageTally = { count: 0, anchorId: undefined };
  let talliedConversationIdentity: string | undefined;

  const [openRoutineRuns, setOpenRoutineRuns] = createSignal<RoutineRunOpenState>(new Map());
  const [settlingThinkingTurns, setSettlingThinkingTurns] = createSignal<ReadonlySet<string>>(new Set());
  const settlingThinkingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let previousActiveTurns = new Set<string>(
    untrack(() =>
      [deps.props.activeTurnId, ...(deps.props.channel?.workingTurns() ?? [])].filter((id): id is string =>
        Boolean(id),
      ),
    ),
  );
  createEffect(
    () => {
      const current = new Set<string>();
      if (deps.props.activeTurnId) current.add(deps.props.activeTurnId);
      for (const id of deps.props.channel?.workingTurns() ?? []) current.add(id);
      return current;
    },
    (current) => {
      for (const id of current) {
        const existing = settlingThinkingTimers.get(id);
        if (existing !== undefined) {
          clearTimeout(existing);
          settlingThinkingTimers.delete(id);
          setSettlingThinkingTurns((turns) => {
            if (!turns.has(id)) return turns;
            const next = new Set(turns);
            next.delete(id);
            return next;
          });
        }
      }
      for (const ended of previousActiveTurns) {
        if (current.has(ended)) continue;
        const existing = settlingThinkingTimers.get(ended);
        if (existing !== undefined) clearTimeout(existing);
        setSettlingThinkingTurns((turns) => (turns.has(ended) ? turns : new Set(turns).add(ended)));
        const timer = setTimeout(() => {
          settlingThinkingTimers.delete(ended);
          setSettlingThinkingTurns((turns) => {
            if (!turns.has(ended)) return turns;
            const next = new Set(turns);
            next.delete(ended);
            return next;
          });
        }, THINKING_ROW_SETTLE_MS);
        settlingThinkingTimers.set(ended, timer);
      }
      previousActiveTurns = current;
    },
  );
  onCleanup(() => {
    for (const timer of settlingThinkingTimers.values()) clearTimeout(timer);
    settlingThinkingTimers.clear();
  });
  const chatMessages = createMemo(() => groupMeetTranscripts(deps.props.messages, deps.props.discontinuous));
  const answeredTurns = createMemo(
    () => new Set(chatMessages().flatMap((message) => (isTurnAnswer(message) ? [message.turnId] : []))),
    { equals: sameSet },
  );
  const thinkingRowHiddenTurns = createMemo(
    () =>
      new Set([
        ...answeredTurns(),
        ...chatMessages().flatMap((message) =>
          message.kind === "memory-changes" || silentAgentAnswer(message) ? [message.turnId] : [],
        ),
        deps.props.activeTurnId ?? undefined,
        ...(deps.props.channel?.workingTurns() ?? []),
        ...settlingThinkingTurns(),
      ]),
    { equals: sameSet },
  );
  const channelAnswerTimes = createMemo(
    () => {
      const times = new Map<string, string>();
      if (!deps.props.channel) return times;
      for (const message of chatMessages())
        if (
          message.turnId &&
          message.createdAt &&
          message.body.trim() &&
          isTurnAnswer(message) &&
          !times.has(message.turnId)
        )
          times.set(message.turnId, message.createdAt);
      return times;
    },
    { equals: sameMap },
  );
  // Upstream (#21805): a progress note that repeats its turn's answer is not shown.
  const answerTexts = createMemo(() => turnAnswers(chatMessages()), {
    equals: (left, right) => sameMap(left, right, (a, b) => a.at === b.at && sameSet(a.texts, b.texts)),
  });
  const turnProvider = (thinking: AgentMessage) =>
    deps.props.channel ? deps.props.channel.author(thinking).agent?.provider : deps.props.agent?.provider;
  // Upstream (#21421): all the agent text of the turn above a waiting question card.
  const turnQuestionContext = (thinking: AgentMessage): AgentMessage[] =>
    questionContextRows(thinking, turnProvider(thinking));
  const showAcpNotes = useShowAcpNotes();
  const turnParts = mapArray(chatMessages, (message): ThinkingPart | undefined =>
    message.kind === "thinking" ? thinkingPart(message) : undefined,
  );
  function thinkingPart(thinking: AgentMessage): ThinkingPart {
    const shownItem = (): NarrationItemFilter =>
      deps.props.responseStyle === "natural"
        ? deps.props.channel
          ? progressOrVisualUpdate
          : agentChatUpdate(showAcpNotes())
        : visualUpdate;
    const narration = createNarrationRows(thinking, () => turnProvider(thinking), shownItem, answerTexts);
    const rows = createMemo(
      (): readonly AgentMessage[] => {
        if (!deps.props.channel) return narration();
        const answeredAt = thinking.turnId ? channelAnswerTimes().get(thinking.turnId) : undefined;
        return narration().filter((row) => !answeredAt || !row.createdAt || row.createdAt <= answeredAt);
      },
      { equals: sameItems },
    );
    const hasSteps = createMemo(
      () => Boolean(thinking.items?.some((item) => item.trim())) || quietRunStepsRow(thinking),
    );
    return { narration, rows, hasSteps };
  }
  const channelWriters = createMemo(() => new Set(deps.props.channel?.workers().map((worker) => worker.id) ?? []), {
    equals: sameSet,
  });
  const turnHeld = createTurnStreamHold(() => deps.props.activeTurnId);
  const held = (message: AgentMessage): boolean =>
    deps.props.channel
      ? heldWhileWritten(message) && message.senderAgentId !== undefined && channelWriters().has(message.senderAgentId)
      : turnHeld(message);
  const updateAnswers = createMemo(() => teammateTurnAnswers(chatMessages()), {
    equals: (left, right) => sameMap(left, right, sameItems),
  });
  const foldedAnswerIds = createMemo(
    () => new Set([...updateAnswers().values()].flatMap((answers) => answers.map((answer) => answer.id))),
    { equals: sameSet },
  );
  const shownMessages = createMemo((previous: AgentMessage[] | undefined) => {
    const progressUpdates = deps.props.responseStyle === "natural";
    const parts = turnParts();
    const turnRowsList: AgentMessage[][] = [];
    const listed = chatMessages().flatMap((message, index) => {
      if (message.kind === "thinking") {
        const part = parts[index];
        const rows = part ? part.rows() : NO_ROWS;
        const showsSteps = message.turnId && !thinkingRowHiddenTurns().has(message.turnId) && part?.hasSteps() === true;
        const turnRows = showsSteps ? [...rows, message] : [...rows];
        turnRowsList.push(turnRows);
        return deps.props.channel ? [] : turnRows;
      }
      if (message.kind === "memory-changes" && answeredTurns().has(message.turnId)) return [];
      return silentAgentAnswer(message) || foldedAnswerIds().has(message.id) ? [] : [message];
    });
    const shown = deps.props.channel
      ? placeTurnRowsByTime(listed, turnRowsList)
      : placeUpdatesAfterSteers(listed, turnRowsList);
    const complete = progressUpdates ? shown.filter((message) => !held(message)) : shown;
    return reuseRows(
      previous,
      summarizeHostedSiteMessages(
        withQuestionContext(
          complete,
          chatMessages(),
          deps.questionTurnId ? deps.questionTurnId() : deps.props.prompt?.turnId,
          turnQuestionContext,
        ),
      ),
    );
  });
  const routineRunTurns = createMemo(() => routineRunTurnMessages(chatMessages(), shownMessages()), {
    equals: (left, right) => sameMap(left, right, sameItems),
  });
  const placeFiles = (rows: AgentMessage[]): AgentMessage[] =>
    deps.props.channel ? rows : placeFilesBelowAnswers(rows);
  const placedRoutineRunTurns = createMemo(
    () => new Map([...routineRunTurns()].map(([runId, rows]) => [runId, placeFiles(rows)] as const)),
  );
  const userRowSeenAt = new Map<string, number>();
  let waitingQuestion:
    | { key: string; owner: string; turnId: string; requestId: string; at: number; closedAt: number | undefined }
    | undefined;
  const [promptHoldClock, setPromptHoldClock] = createSignal(0);
  const promptHold = createMemo(
    () => {
      promptHoldClock();
      const held = new Set<string>();
      let revealAt: number | undefined;
      const now = Date.now();
      const owner = `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`;
      const prompt = deps.props.channel ? undefined : deps.props.prompt;
      const closesForMessage = prompt !== undefined && !prompt.detached && prompt.turnId === deps.props.activeTurnId;
      if (waitingQuestion?.owner !== owner) waitingQuestion = undefined;
      if (prompt && closesForMessage) {
        const key = `${prompt.turnId}\u0000${String(prompt.requestId)}`;
        if (waitingQuestion?.key !== key)
          waitingQuestion = {
            key,
            owner,
            turnId: prompt.turnId,
            requestId: String(prompt.requestId),
            at: now,
            closedAt: undefined,
          };
      } else if (prompt) waitingQuestion = undefined;
      else if (waitingQuestion) waitingQuestion.closedAt ??= now;
      const waiting = waitingQuestion;
      if (!waiting) {
        userRowSeenAt.clear();
        return { held, revealAt };
      }
      const question = deps.props.messages.find(
        (message) =>
          message.turnId === waiting.turnId && String(message.questionPrompt?.requestId) === waiting.requestId,
      );
      const rowDone = Boolean(question?.questionPrompt?.resolution);
      const closedLongAgo = waiting.closedAt !== undefined && now - waiting.closedAt >= PROMPT_SEND_HOLD_MS;
      if (!prompt && (rowDone || closedLongAgo)) {
        waitingQuestion = undefined;
        userRowSeenAt.clear();
        return { held, revealAt };
      }
      const rows = [...shownMessages(), ...deps.pendingMessages()].filter((message) => message.author === "you");
      for (const message of rows) {
        if (!userRowSeenAt.has(message.id)) userRowSeenAt.set(message.id, now);
        const seenAt = userRowSeenAt.get(message.id) ?? now;
        const until = seenAt + PROMPT_SEND_HOLD_MS;
        const beforeQuestion =
          question?.createdAt !== undefined &&
          message.createdAt !== undefined &&
          message.createdAt <= question.createdAt;
        if (beforeQuestion || seenAt <= waiting.at || until <= now) continue;
        held.add(message.id);
        revealAt = Math.min(revealAt ?? until, until);
      }
      return { held, revealAt };
    },
    { equals: (left, right) => left.revealAt === right.revealAt && sameSet(left.held, right.held) },
  );
  createEffect(
    () => promptHold().revealAt,
    (revealAt) => {
      if (revealAt === undefined) return;
      const timer = setTimeout(() => setPromptHoldClock((tick) => tick + 1), Math.max(0, revealAt - Date.now()));
      return () => clearTimeout(timer);
    },
  );
  const rowArrivals = new Map<string, number>();
  let rowArrivalOwner: string | undefined;
  let rowArrivalsLoaded = false;
  const drawnMessages = createMemo((previous: AgentMessage[] | undefined) => {
    const { held } = promptHold();
    const rows = placeRoutineRunTurns(
      summarizeRoutineRunMessages(shownMessages()),
      routineRunTurns(),
      openRoutineRuns(),
    );
    const pending = deps.pendingMessages();
    const owner = `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`;
    if (owner !== rowArrivalOwner) {
      rowArrivalOwner = owner;
      rowArrivals.clear();
      rowArrivalsLoaded = false;
    }
    const known = rows.some((row) => rowArrivals.has(row.id));
    const lastEarlier = rows.findLastIndex((row) => rowArrivals.get(row.id) === 0);
    const appends = rowArrivalsLoaded && pending.length > 0 && (known || rowArrivals.size === 0);
    const now = Date.now();
    rows.forEach((row, index) => {
      if (!rowArrivals.has(row.id)) rowArrivals.set(row.id, appends && index > lastEarlier ? now : 0);
    });
    if (rowArrivals.size > rows.length + ROW_ARRIVALS_SLACK) {
      const shown = new Set(rows.map((row) => row.id));
      for (const id of rowArrivals.keys()) if (!shown.has(id)) rowArrivals.delete(id);
    }
    if (deps.props.loaded) rowArrivalsLoaded = true;
    const placedIds = deps.arrivalPlacedSendIds();
    const placed = pending.filter((message) => placedIds.has(message.id));
    const drawn = [
      ...placePendingByArrival(rows, placed, rowArrivals, deps.ownSendTimes()),
      ...pending.filter((message) => !placedIds.has(message.id)),
    ];
    return reuseRows(previous, placeFiles(held.size === 0 ? drawn : drawn.filter((message) => !held.has(message.id))));
  });
  const placedPages = createPlacedPages(
    drawnMessages,
    untrack(() => conversationRuntime(deps.props).visualPage),
  );
  const listedMessages = createMemo(() => {
    const { replyByPage } = placedPages();
    return replyByPage.size ? drawnMessages().filter((message) => !replyByPage.has(message.id)) : drawnMessages();
  });
  function toggleRoutineRun(marker: RoutineRunToggleMarkerModel): void {
    const key = routineRunToggleKey(marker);
    setOpenRoutineRuns((open) => new Map(open).set(key, marker.expanded !== true));
  }
  const [openActivityGroups, setOpenActivityGroups] = createSignal<ReadonlySet<string>>(new Set());
  function toggleActivityGroup(marker: ActivityGroupMarkerModel): void {
    setOpenActivityGroups((open) => {
      const next = new Set(open);
      if (!next.delete(marker.groupId)) next.add(marker.groupId);
      return next;
    });
  }
  const [openAgentMessages, setOpenAgentMessages] = createSignal<ReadonlySet<string>>(new Set());
  function toggleAgentMessage(messageId: string): void {
    setOpenAgentMessages((open) => {
      const next = new Set(open);
      if (!next.delete(messageId)) next.add(messageId);
      return next;
    });
  }
  const visitUnread = createMemo<{ identity: string; messageId: string | null }>((previous) => {
    const identity = `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`;
    const messageId = deps.props.firstUnreadMessageId;
    if (previous?.identity === identity && !messageId) return previous;
    return { identity, messageId };
  });
  const unreadBoundaryMessageId = createMemo(() => {
    const firstUnreadMessageId = visitUnread().messageId;
    if (!firstUnreadMessageId) return firstUnreadMessageId;
    const start = deps.props.messages.findIndex((message) => message.id === firstUnreadMessageId);
    if (start < 0) return firstUnreadMessageId;
    const rows = listedMessages();
    const meeting = rows.find((row) => row.meetTranscript?.ids.includes(firstUnreadMessageId));
    if (meeting) return meeting.id;
    const answerId = answersAbovePlacedFiles(rows).get(firstUnreadMessageId)?.id ?? firstUnreadMessageId;
    const index = rows.findIndex((row) => row.id === answerId);
    const answer = rows[index];
    if (answer?.turnId && isTurnAnswer(answer)) {
      let boundary = answer;
      for (let i = index - 1; i >= 0; i--) {
        const update = rows[i];
        if (update?.itemType !== "commentary" || update.turnId !== answer.turnId) break;
        boundary = update;
      }
      return boundary.id;
    }
    const drawn = new Set(rows.map((message) => message.id));
    return deps.props.messages.slice(start).find((message) => drawn.has(message.id))?.id ?? null;
  });
  const timelineMessages = createMemo((previous: AgentMessage[] | undefined) => {
    const boundaryId = unreadBoundaryMessageId();
    const group = (messages: readonly AgentMessage[]) => {
      const cards = groupRoutineCards(messages, boundaryId);
      const agentMessages = groupAgentMessageMarkers(cards, boundaryId);
      const routines = groupRoutineRunMarkers(agentMessages, boundaryId);
      const skills = groupSkillInstallMarkers(routines, boundaryId);
      return foldActivityRows(skills, openActivityGroups(), boundaryId);
    };
    const state = deps.props.contextState;
    const startedAt =
      state?.agentId === deps.props.agent?.id && state?.threadId === deps.props.agent?.threadId
        ? state?.compaction?.startedAt
        : undefined;
    const messages = markOpenAgentMessages(listedMessages(), openAgentMessages(), updateAnswers());
    const boundary =
      startedAt === undefined
        ? -1
        : messages.findIndex((message) => message.createdAt && Date.parse(message.createdAt) > startedAt);
    const rows =
      boundary < 0 ? group(messages) : [...group(messages.slice(0, boundary)), ...group(messages.slice(boundary))];
    return reuseRows(previous, expandRoutineRunGroups(rows, messages, placedRoutineRunTurns(), openRoutineRuns()));
  });
  const rowKey = (message: AgentMessage): string =>
    message.meetTranscript ? message.id : (deps.handedOverRowKeys().get(message.id) ?? message.id);
  const timelineIndexById = createMemo(() => {
    const indexes = new Map<VirtualItem["key"], number>();
    timelineMessages().forEach((message, index) => {
      indexes.set(message.id, index);
      for (const id of message.meetTranscript?.ids ?? []) indexes.set(id, index);
      indexes.set(rowKey(message), index);
      if (message.actionMarker?.kind === "routine-run-cards") {
        for (const run of message.actionMarker.runs) indexes.set(run.id, index);
      }
    });
    timelineMessages().forEach((message, index) => {
      for (const id of groupedMessageIds(message)?.split(" ") ?? []) if (!indexes.has(id)) indexes.set(id, index);
      for (const id of placedPages().pagesByReply.get(message.id) ?? []) indexes.set(id, index);
    });
    return indexes;
  });
  const timelineRows = createMemo(
    () =>
      chatMessages()
        .filter((message) => !message.meetTranscript && message.itemType !== "call-status")
        .map((message) => ({ id: message.id, countable: countableTimelineMessage(message) })),
    {
      equals: (left, right) =>
        left.length === right.length &&
        left.every((row, index) => row.id === right[index]?.id && row.countable === right[index]?.countable),
    },
  );

  function clearNewMessages(): void {
    newMessages = anchorNewMessages(timelineRows());
    setNewMessageCount(0);
  }

  createEffect(
    () => {
      const rows = timelineRows();
      return {
        identity: `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`,
        rows,
        length: rows.length,
        lastId: rows.at(-1)?.id,
      };
    },
    ({ identity, rows }) => {
      if (identity !== talliedConversationIdentity) {
        talliedConversationIdentity = identity;
        newMessages = anchorNewMessages(rows);
        setNewMessageCount(0);
        setUsedPageIds(new Set<string>());
        return;
      }
      newMessages = tallyNewMessages(newMessages, rows, deps.sticky.getStickToLatest());
      setNewMessageCount(newMessages.count);
    },
  );

  createEffect(
    () =>
      deps.props.loaded &&
      (timelineMessages().length === 0 || atHistoryBoundary()) &&
      deps.props.hasOlder &&
      !deps.props.loadingOlder &&
      !deps.props.olderError,
    (needsOlderPage) => {
      if (!needsOlderPage) return;
      if (untrack(() => timelineMessages().length) > 0 && !updateHistoryBoundary()) return;
      deps.props.onLoadOlder?.();
    },
  );

  function keepPageDrawn(messageId: string): void {
    if (untrack(usedPageIds).has(messageId)) return;
    setUsedPageIds((ids) => new Set([...ids, messageId]));
  }
  const usedPageIndexes = createMemo(
    () => {
      const indexes = timelineIndexById();
      return [...usedPageIds()].flatMap((id) => indexes.get(id) ?? []);
    },
    { equals: (left, right) => left.length === right.length && left.every((index, at) => index === right[at]) },
  );

  const rowEstimate = untrack(() => deps.props.channel) ? 84 : 128;
  const messageVirtualizer = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: () => timelineMessages().length,
    getScrollElement: () => deps.elements.scrollElement() ?? null,
    estimateSize: () => rowEstimate,
    getItemKey: (index) => {
      const message = timelineMessages()[index];
      return message ? rowKey(message) : index;
    },
    scrollMargin: virtualScrollMargin,
    sizeCache: chatRowSizeCache,
    keptIndexes: usedPageIndexes,
    stickToLatest: deps.sticky.getStickToLatest,
    followLatest: deps.sticky.followLatest,
    openAt: deps.sticky.openAt,
    openedAt: deps.sticky.openedAt,
    ...(deps.sticky.placesView ? { placesView: deps.sticky.placesView } : {}),
    ...(deps.sticky.drawnBelowBy ? { drawnBelowBy: deps.sticky.drawnBelowBy } : {}),
    drawsAllRows: deps.drawsAllRows,
    opening: deps.opening,
    onChange: (instance) => {
      const first = instance.getVirtualItems()[0];
      if (!first) return;
      firstRenderedIndex = first.index;
      // The virtualizer's own scroll position and view height: no layout read in the scroll's task.
      const top = instance.scrollOffset;
      const height = instance.scrollRect?.height;
      if (!untrack(deps.opening))
        updateHistoryBoundary(undefined, top !== null && height ? { top, height } : undefined);
      if (instance.range) scheduleDiagramPrefetch(instance.range.startIndex, instance.range.endIndex);
    },
  });

  // Fork (docs/fork/FEATURES.md, "perf-scroll"): the diagrams and pictures of the rows next to the view (more
  // above: older rows come into view while reading back) load before those rows are drawn, so a row comes with
  // its diagram drawn and its picture's size known (mermaid-prefetch.ts, recent-chat-images.ts).
  let prefetchRange: [number, number] = [0, -1];
  let prefetchTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleDiagramPrefetch(start: number, end: number): void {
    prefetchRange = [start, end];
    if (prefetchTimer !== undefined) return;
    prefetchTimer = setTimeout(() => {
      prefetchTimer = undefined;
      const rows = untrack(timelineMessages);
      const [first, last] = prefetchRange;
      const near: AgentMessage[] = [];
      const take = (index: number) => {
        const message = rows[index];
        if (message && message.streaming !== true) near.push(message);
      };
      for (let step = 1; step <= DIAGRAM_PREFETCH_ROWS_ABOVE; step += 1) {
        take(first - step);
        if (step <= DIAGRAM_PREFETCH_ROWS_BELOW) take(last + step);
      }
      prefetchMermaidDiagrams(
        near.flatMap((message) => (message.author === "agent" && message.body ? [message.body] : [])),
      );
      // Nearest last: the pictures warm from the end of the list.
      warmChatPictures(
        near
          .slice(0, PICTURE_PREFETCH_ROWS)
          .reverse()
          .flatMap((message) => message.attachments ?? []),
      );
    }, DIAGRAM_PREFETCH_DELAY_MS);
  }
  onCleanup(() => {
    if (prefetchTimer !== undefined) clearTimeout(prefetchTimer);
  });

  function updateHistoryBoundary(
    element = deps.elements.scrollElement(),
    view?: { top: number; height: number },
  ): boolean {
    const followsLatest = deps.sticky.getStickToLatest();
    const firstRow = firstRenderedIndex;
    const reached =
      chatHistoryBoundaryReached(element, firstRow, followsLatest, deps.sticky.readerDragging?.() !== true, view) &&
      (!followsLatest || currentRowsRendered(element));
    setAtHistoryBoundary(reached);
    return reached;
  }

  function currentRowsRendered(element: HTMLElement | undefined): boolean {
    const messages = untrack(timelineMessages);
    if (!element || messages.length === 0) return true;
    // Fork (perf F3): the last marked row from the end of the list, not a query over every row of the chat.
    let lastId: string | null | undefined;
    for (
      let row = deps.elements.virtualRoot()?.lastElementChild, checked = 0;
      row && lastId === undefined && checked < LAST_MARK_ROWS;
      row = row.previousElementSibling, checked += 1
    ) {
      const marks = row.querySelectorAll("[data-chat-search-message]");
      if (marks.length > 0) lastId = marks[marks.length - 1]?.getAttribute("data-chat-search-message");
    }
    if (lastId === undefined) {
      const marks = element.querySelectorAll("[data-chat-search-message]");
      lastId = marks[marks.length - 1]?.getAttribute("data-chat-search-message");
    }
    if (!lastId) return element.querySelector(".virtual-chat-row") !== null;
    return messages.findLastIndex((message) => message.id === lastId) !== -1;
  }

  function oldestMessageNearView(element = deps.elements.scrollElement()): string | undefined {
    if (!element) return undefined;
    const keepFrom = element.getBoundingClientRect().top - element.clientHeight;
    const rows = untrack(timelineMessages);
    const storedIds = new Set(deps.props.messages.map((message) => message.id));
    let first = rows.length;
    for (const row of element.querySelectorAll<HTMLElement>(".virtual-chat-row[data-index]")) {
      const index = Number(row.dataset.index);
      if (Number.isInteger(index) && index < first && row.getBoundingClientRect().bottom > keepFrom) first = index;
    }
    return rows.slice(first).find((message) => storedIds.has(message.id))?.id;
  }

  function updateScrollFade(element = deps.elements.scrollElement()) {
    if (!element) return;
    scrollFades.measure();
    updateHistoryBoundary(element);
    const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
    setShowScrollToLatest(remaining > 80 && !deps.sticky.getStickToLatest());
    setLatestScrollAt(remaining <= 80 && deps.sticky.getStickToLatest() ? performance.now() : null);
    if (remaining <= 80) clearNewMessages();
  }

  createEffect(
    () =>
      deps.props.loaded &&
      !deps.props.activeTurnId &&
      !deps.props.loadingOlder &&
      !deps.props.discontinuous &&
      !deps.keepsLoadedRows() &&
      !deps.props.messages.slice(-50).some(isMeetSpeech)
        ? latestScrollAt()
        : null,
    (scrolledAt) => {
      if (scrolledAt === null) return;
      const timer = setTimeout(() => {
        if (deps.sticky.getStickToLatest()) {
          deps.props.onRestAtLatest?.(deps.sticky.getStickToLatest, oldestMessageNearView());
        }
      }, LATEST_REST_MS);
      return () => clearTimeout(timer);
    },
  );

  function updateVirtualScrollMargin(): void {
    setVirtualScrollMargin(calculateChatScrollMargin(deps.elements.scrollElement(), deps.elements.virtualRoot()));
  }

  function updateUnreadDividerVisibility(): void {
    if (deps.sticky.getCurrentUnreadCount() === 0) {
      setUnreadDividerVisible(undefined);
      return;
    }
    const scrollElement = deps.elements.scrollElement();
    const unreadMessagesDivider = deps.elements.unreadMessagesDivider();
    setUnreadDividerVisible(
      Boolean(
        scrollElement && unreadMessagesDivider && unreadMessagesDividerIsVisible(scrollElement, unreadMessagesDivider),
      ),
    );
  }

  function scheduleUnreadDividerVisibilityUpdate(): void {
    if (unreadVisibilityFrame !== undefined) return;
    unreadVisibilityFrame = requestAnimationFrame(() => {
      unreadVisibilityFrame = undefined;
      updateUnreadDividerVisibility();
    });
  }

  onCleanup(() => {
    if (unreadVisibilityFrame !== undefined) cancelAnimationFrame(unreadVisibilityFrame);
    unreadVisibilityFrame = undefined;
  });

  async function markUnreadMessages(): Promise<void> {
    if (deps.markingRead()) return;
    const agentId = conversationOwnerId(deps.props);
    const target = agentId ? { agentId, serverId: deps.props.server?.id ?? "local" } : undefined;
    deps.setMarkingRead(true);
    deps.setComposerError(null, target);
    try {
      await deps.props.onMarkRead();
    } catch (error) {
      deps.setComposerError(currentText().errorMessage(error, currentText().t("chat.unread.markReadFailed")), target);
    } finally {
      deps.setMarkingRead(false);
    }
  }

  function storedUnreadMessageId(boundary: string): string {
    if (deps.props.messages.some((message) => message.id === boundary)) return boundary;
    return visitUnread().messageId ?? boundary;
  }

  let unreadJumpMessageId: string | undefined;

  function takeUnreadJump(messageId: string): boolean {
    if (unreadJumpMessageId !== messageId) return false;
    unreadJumpMessageId = undefined;
    return true;
  }

  async function jumpToUnreadMessages(): Promise<void> {
    const scrollElement = deps.elements.scrollElement();
    const unreadMessagesDivider = deps.elements.unreadMessagesDivider();
    if (!scrollElement) return;
    const unreadBoundary = unreadBoundaryMessageId();
    if (!unreadBoundary) {
      if (deps.props.firstUnreadMessageId) await markUnreadMessages();
      return;
    }
    if (!unreadMessagesDivider) {
      if (!deps.props.onOpenSearchMessage) {
        const drawnDivider = await drawUnreadDivider(unreadBoundary);
        if (drawnDivider) await scrollToDrawnUnreadDivider(scrollElement, drawnDivider);
        else await markUnreadMessages();
        return;
      }
      unreadJumpMessageId = storedUnreadMessageId(unreadBoundary);
      try {
        await deps.props.onOpenSearchMessage(unreadJumpMessageId);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      } finally {
        unreadJumpMessageId = undefined;
      }
      await markUnreadMessages();
      return;
    }
    await scrollToDrawnUnreadDivider(scrollElement, unreadMessagesDivider);
  }

  async function drawUnreadDivider(boundary: string): Promise<HTMLDivElement | undefined> {
    const rowIndex = timelineIndexById().get(boundary);
    if (rowIndex === undefined) return undefined;
    deps.sticky.setStickToLatest(false);
    for (let frame = 0; frame < UNREAD_DIVIDER_DRAW_FRAMES; frame += 1) {
      messageVirtualizer.scrollToIndex(rowIndex);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const divider = deps.elements.unreadMessagesDivider();
      if (divider) return divider;
    }
    return undefined;
  }

  async function scrollToDrawnUnreadDivider(scrollElement: HTMLDivElement, divider: HTMLDivElement): Promise<void> {
    const firstUnreadMessage = divider.nextElementSibling instanceof HTMLElement ? divider.nextElementSibling : divider;
    deps.sticky.setStickToLatest(false);
    scrollToUnreadBoundary(scrollElement, firstUnreadMessage);
    await markUnreadMessages();
    requestAnimationFrame(() => {
      const settledBoundary = divider.isConnected ? divider : firstUnreadMessage;
      if (settledBoundary.isConnected) {
        scrollToUnreadBoundary(scrollElement, settledBoundary);
      }
    });
  }

  const shownConversation = () => `${deps.props.server?.id ?? "local"}:${conversationOwnerId(deps.props) ?? ""}`;

  async function jumpToLatestMessage(): Promise<void> {
    const scrollElement = deps.elements.scrollElement();
    if (!scrollElement) return;
    deps.sticky.setStickToLatest(true);
    clearNewMessages();
    if (deps.props.discontinuous) {
      const conversation = shownConversation();
      await deps.props.onLoadLatest?.();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      if (shownConversation() !== conversation) return;
    }
    // Fork (docs/fork/FEATURES.md, "perf-scroll"): from far above, the latest rows are drawn in place now and rise
    // into view; a smooth scroll drew every row on the way (1.5 s and 20-50 ms frames through a long chat).
    if (messageVirtualizer.jumpToLatest()) playLatestArrival(scrollElement);
    else scrollToLatestMessage(scrollElement);
  }

  async function leaveOldMessages(): Promise<void> {
    if (!deps.props.discontinuous) return;
    try {
      await jumpToLatestMessage();
    } catch {
      actionToast.error(currentText().t("app.errorStatus.messageLoad"));
    }
  }

  return {
    scrollFades,
    shownMessages,
    virtualScrollMargin,
    showScrollToLatest,
    setShowScrollToLatest,
    unreadDividerVisible,
    setUnreadDividerVisible,
    newMessageCount,
    clearNewMessages,
    messageVirtualizer,
    timelineMessages,
    placedPages,
    toggleRoutineRun,
    toggleActivityGroup,
    toggleAgentMessage,
    updateAnswers,
    timelineIndexById,
    keepPageDrawn,
    unreadBoundaryMessageId,
    updateScrollFade,
    updateVirtualScrollMargin,
    updateUnreadDividerVisibility,
    scheduleUnreadDividerVisibilityUpdate,
    markUnreadMessages,
    jumpToUnreadMessages,
    takeUnreadJump,
    jumpToLatestMessage,
    leaveOldMessages,
  };
}

const DIAGRAM_PREFETCH_ROWS_ABOVE = 24;
const DIAGRAM_PREFETCH_ROWS_BELOW = 6;
const DIAGRAM_PREFETCH_DELAY_MS = 60;
const PICTURE_PREFETCH_ROWS = 12;

/** Fork (perf F3): how many rows from the end `currentRowsRendered` looks at before it queries the whole chat. */
const LAST_MARK_ROWS = 6;

export function withQuestionContext(
  shown: AgentMessage[],
  messages: readonly AgentMessage[],
  waitingTurnId: string | undefined,
  narration: (thinking: AgentMessage) => AgentMessage[],
): AgentMessage[] {
  const thinkingByTurn = new Map(
    messages.flatMap((message) =>
      message.kind === "thinking" && message.turnId ? [[message.turnId, message] as const] : [],
    ),
  );
  const placed = new Set(shown.map((message) => message.id));
  const contextOf = (turnId: string | undefined, askedAt?: string): AgentMessage | undefined => {
    const thinking = turnId ? thinkingByTurn.get(turnId) : undefined;
    const rows = thinking ? narration(thinking) : [];
    const context =
      askedAt === undefined ? rows.at(-1) : rows.findLast((row) => row.createdAt && row.createdAt <= askedAt);
    if (!context || placed.has(context.id)) return undefined;
    placed.add(context.id);
    return context;
  };
  const rows = shown.flatMap((message) => {
    const context =
      message.questionPrompt?.resolution && message.createdAt
        ? contextOf(message.turnId, message.createdAt)
        : undefined;
    return context ? [context, message] : [message];
  });
  const waitingThinking = waitingTurnId ? thinkingByTurn.get(waitingTurnId) : undefined;
  if (!waitingTurnId || !waitingThinking) return rows;
  const turnText = narration(waitingThinking);
  const since = questionContextStart(messages, waitingTurnId);
  const recent = turnText.filter((row) => !since || !row.createdAt || row.createdAt > since);
  const answered = messages.filter(
    (message) => message.turnId === waitingTurnId && Boolean(message.questionPrompt?.resolution),
  );
  const answeredAt = answered.reduce<string | undefined>(
    (latest, message) => (message.createdAt && (!latest || message.createdAt > latest) ? message.createdAt : latest),
    undefined,
  );
  const afterAnswer =
    answered.length > 0
      ? turnText.filter((row) => answeredAt && row.createdAt && row.createdAt > answeredAt)
      : turnText;
  const fallback = afterAnswer.slice(-1);
  const context = (recent.length > 0 ? recent : fallback).filter(
    (row, index, all) => !placed.has(row.id) && (index === all.length - 1 || !row.streaming),
  );
  return context.reduce((placedRows, row) => placeInTurn(placedRows, row, waitingTurnId), rows);
}

function questionContextStart(messages: readonly AgentMessage[], turnId: string): string | undefined {
  let start: string | undefined;
  for (const message of messages) {
    const boundary = message.author === "you" || Boolean(message.questionPrompt?.resolution);
    if (message.turnId === turnId && boundary && message.createdAt && (!start || message.createdAt > start))
      start = message.createdAt;
  }
  return start;
}

function placeInTurn(rows: AgentMessage[], row: AgentMessage, turnId: string): AgentMessage[] {
  const writtenAt = row.createdAt;
  const later = writtenAt
    ? rows.findIndex(
        (message) =>
          message.turnId === turnId &&
          message.kind !== "thinking" &&
          message.createdAt !== undefined &&
          message.createdAt > writtenAt,
      )
    : -1;
  const turnEnd = rows.findLastIndex((message) => message.turnId === turnId) + 1;
  const at = later >= 0 ? later : turnEnd > 0 ? turnEnd : rows.length;
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

function placePendingByArrival(
  rows: AgentMessage[],
  pending: readonly AgentMessage[],
  arrivals: ReadonlyMap<string, number>,
  ownSendTimes: ReadonlyMap<string, number>,
): AgentMessage[] {
  const firstPending = pending[0];
  if (!firstPending) return rows;
  const sentAt = (message: AgentMessage) => Date.parse(message.createdAt ?? "");
  const arrivedAt = (row: AgentMessage) => ownSendTimes.get(row.id) ?? arrivals.get(row.id) ?? 0;
  const firstSentAt = sentAt(firstPending);
  const later = rows.findLastIndex((row) => !(arrivedAt(row) >= firstSentAt)) + 1;
  const laterRows = rows.slice(later);
  const slots = pending.map((message) => {
    const slot = laterRows.findIndex((row) => arrivedAt(row) >= sentAt(message));
    return slot < 0 ? laterRows.length : slot;
  });
  const pendingAt = (slot: number) => pending.filter((_, index) => slots[index] === slot);
  return [
    ...rows.slice(0, later),
    ...laterRows.flatMap((row, slot) => [...pendingAt(slot), row]),
    ...pendingAt(laterRows.length),
  ];
}
