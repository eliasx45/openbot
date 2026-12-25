import {
  type AgentEvent,
  type AgentRuntimeSnapshot,
  CONVERSATION_SNAPSHOT_MESSAGE_LIMIT,
  type ConversationPage,
  type ConversationPageInfo,
  type ConversationReadState,
  type ConversationSnapshot,
  LOCAL_SERVER_ID,
  openExchangesOutside,
  type PinnedMessagesSnapshot,
} from "@openbot/contracts/ipc";
import { THREAD_MESSAGE_SEARCH_PAGE_LIMIT } from "@openbot/contracts/team-protocol/thread-message-search-v1";
import { cleanAgentMessageText } from "@openbot/team-client/agent-message-text";
import { createVisibleMessageSearch } from "@openbot/team-client/conversation-visibility";
import type { AgentMessage, ComposerThreadMessageMatch } from "@openbot/ui/data";
import { warmChatPictures } from "@openbot/ui/features/conversation/recent-chat-images";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, createStore, onCleanup, untrack } from "solid-js";
import { onScopedAgentEvent } from "../../agent-event-hub";
import { noteAgentRequest } from "../../agent-requests";
import { desktopAnalytics } from "../../analytics";
import {
  agentMessagesEqual,
  collectThreadMessageMatches,
  formatMessageTime,
  placeTurnStepRows,
  projectedAgentMessage,
  projectionKey,
  toAgentMessage,
  toAgentMessages,
} from "../../app-message-projection";
import { createStoredMessage, markStoredFrom, storedFrom, updateStored } from "../../app-stored-values";
import { rendererPerfCount } from "../../perf-count";
import { usePlatform } from "../../platform";
import { createScopeGuard } from "../../scope-lifetime";
import { createSimpleContext } from "../../simple-context";
import { useTurns } from "../../turns";
import { isConnectionDrop, useUiErrors } from "../../ui-errors";
import { useAuth } from "../account/account-context";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgentReadTracking } from "../agents/agent-read-tracking";
import { attentionKey } from "../agents/agent-runtime-snapshot";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useServers } from "../servers/servers-context";
import { noteLicenseReminderSend } from "../settings/license-reminder";
import { notifyTeamTyping } from "../team/team-typing";
import { useWindowPage } from "../window/window-page-context";
import { takeAttachmentKinds } from "./attachment-analytics";
import { chatScrollMemory, chatScrollMemoryKey, keptMessageCount } from "./chat-scroll-memory";
import {
  agentConversationKey,
  agentMessageKey,
  deleteAgentMessageBodies,
  messagePromptRequestKey,
  promptRequestKey,
} from "./conversation-keys";
import { mergeConversationPage, mergeReplyOriginals, pageRows, pageWindow, snapshotRows } from "./conversation-merge";
import { conversationPort } from "./conversation-port";
import {
  decideAgentAutoRead,
  heldUnreadState,
  isIncomingAgentMessage,
  latestIncomingConversationMessage,
  latestVisibleAgentMessageId,
  markedReadState,
  markedUnreadState,
  preserveKnownAgentUnread,
  readStateForMessages,
  retainedAutoReadState,
  sameReadState,
} from "./conversation-read-state";
import type { AgentSendMessageResult, ConversationMessagePins } from "./conversation-types";
import { useDirectMessages } from "./direct-messages-context";
import { noteAgentMessageSent } from "./github-star-prompt";
import { noteSocialFollowMessageSent } from "./social-follow-prompt";
import { absentSentMessageIds } from "./stores/pending-send-store";
import { liveWorkCards } from "./subagent-dock";

type ConversationDeltaEvent = Extract<AgentEvent, { type: "conversation-delta" }>;

const LATEST_PAGE_SIZE = 50;
const REMOTE_LATEST_PAGE_SIZE = 24;
const INACTIVE_PRUNE_THRESHOLD = 100;
const PREFETCH_CACHE_LIMIT = 24;
/** The newest messages of a prefetched chat whose pictures load ahead (about its latest view). */
const PREFETCH_PICTURE_ROWS = 16;
const REMOTE_RETURN_REFRESH_INTERVAL_MS = 30_000;
const INACTIVE_SNAPSHOT_TAIL = LATEST_PAGE_SIZE * 4;
// Fork (docs/fork/FEATURES.md #132): the agent chat shows a delivery only once its provider took it.
const HOLD_STARTING = { holdStarting: true } as const;
const OPEN_CHAT_RETAINED_MESSAGES = LATEST_PAGE_SIZE * 3;
const RUNTIME_REPLY_READ_ATTEMPTS = 2;
const LEAVE_OLD_MESSAGES_READ_ATTEMPTS = 4;

interface PrefetchedConversationPage {
  page: ConversationPage;
  limit: number;
}

interface InFlightPrefetch {
  serverId: string;
  limit: number;
  promise: Promise<ConversationPage>;
}

type MissingMessageReads = Map<
  string,
  { messageId: string; attempts: number; reading: Promise<readonly string[]> | null }
>;

function latestRealMessageId(messages: readonly AgentMessage[] | undefined): string | null {
  if (!messages) return null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && !message.id.startsWith("thinking:") && !message.id.startsWith("ui-")) return message.id;
  }
  return null;
}

function trimToLatestPage(conversation: ConversationState, readingRowId?: string): void {
  const keep = keptMessageCount(conversation.messages, LATEST_PAGE_SIZE, readingRowId);
  if (conversation.messages.length <= keep) return;
  const tail = conversation.messages.slice(-keep);
  const removed = conversation.messages.slice(0, -keep);
  // Fork (docs/fork/FEATURES.md, "Replies stay in a long turn"): a kept message keeps the steps row of
  // its turn, which holds the turn's replies and stands where the turn's first step is.
  const keptTurns = new Set(tail.flatMap((message) => (message.turnId ? [message.turnId] : [])));
  const turnSteps = removed.filter(
    (message) => message.kind === "thinking" && message.turnId !== undefined && keptTurns.has(message.turnId),
  );
  const kept = [...turnSteps, ...tail];
  const removedById = new Map(removed.map((message) => [message.id, message]));
  const references: Record<string, AgentMessage> = {};
  for (const message of kept) {
    const originalId = message.replyToMessageId;
    const original = originalId ? (removedById.get(originalId) ?? conversation.references?.[originalId]) : undefined;
    if (originalId && original) references[originalId] = original;
  }
  conversation.messages = kept;
  conversation.references = references;
  conversation.page = { hasOlder: true, olderCursor: null };
}

function lacksOlderCursor(page: ConversationPageInfo | undefined): boolean {
  return !page || (page.hasOlder && !page.olderCursor);
}

function pageReferences(page: ConversationPage): Record<string, AgentMessage> {
  return Object.fromEntries(
    Object.entries(page.references).map(([id, message]) => [id, toAgentMessage(message, page.agentId)]),
  );
}

interface ConversationState {
  messages: AgentMessage[];
  threadId?: string | null;
  loaded?: boolean;
  loading?: boolean;
  loadError?: string | null;
  revision?: number;
  page?: ConversationPageInfo;
  windowMode?: "latest" | "around";
  references?: Record<string, AgentMessage>;
  missingReferences?: Record<string, true>;
  olderLoading?: boolean;
  olderError?: string | null;
  read?: ConversationReadState | undefined;
  recentReply?: boolean;
  /** Fork (docs/fork/FEATURES.md, thread-bugs B3): the live cards of the newest snapshot. */
  liveCards?: AgentMessage[];
}

const Conversation = createSimpleContext({
  name: "Conversation",
  init: () => {
    const windowPage = useWindowPage();
    const { appFocused, chatWindow, landingPreview } = usePlatform();
    const { activeServerId, activeServer } = useServers();
    // Fork (docs/fork/FEATURES.md #165): a chat left higher up keeps its rows from there when it is closed.
    const readingRowOf = (agentId: string): string | undefined =>
      chatScrollMemory.get(chatScrollMemoryKey(untrack(activeServerId), agentId))?.rowKey;
    const { agentChatsToMarkRead, agentChatsToRetryRead, autoReadAgentMessages } = useAgentReadTracking();
    const scopeIsCurrent = createScopeGuard();
    const agentTasks = useAgentTasks();
    const { activeDirectMemberId } = useDirectMessages();
    const channels = useChannels();
    const {
      activeAgent,
      activeAgentId,
      agentList,
      agentStatus,
      agentChatOpenRevision,
      setAgentChatOpenRevision,
      appendUiError,
      analyticsAgentProperties,
      agentSetupOpen,
      explicitlyOpenedAgentChatId,
      uiErrors,
      setUiErrors,
    } = useAgents();
    const {
      activeTurns,
      completedTurnByAgent,
      pendingPrompts,
      setPendingPrompts,
      presentedPromptResolutions,
      setPresentedPromptResolutions,
      submittedPromptRequests,
      setSubmittedPromptRequests,
      setActiveTurns,
      setTurnProgress,
    } = useTurns();
    const { clearUiErrors } = useUiErrors();
    const { centralAuth } = useAuth();
    const prefetchedConversationPages = new Map<string, PrefetchedConversationPage>();
    const inFlightPrefetches = new Map<string, InFlightPrefetch>();
    const staleLocalConversations = new Set<string>();
    const cachedPinnedMessages = new Map<string, PinnedMessagesSnapshot>();
    const [forcedRefreshRevision, setForcedRefreshRevision] = createSignal(0);
    const signedInAccount = createMemo(() => {
      const auth = centralAuth();
      return auth.status === "signed_in" ? auth.user.id : null;
    });
    createEffect(
      () => ({ account: signedInAccount(), readError: currentText().t("chat.errorStatus.readState") }),
      ({ account, readError }, previous) => {
        if (!previous || account === previous.account) return;
        prefetchedConversationPages.clear();
        inFlightPrefetches.clear();
        staleLocalConversations.clear();
        cachedPinnedMessages.clear();
        if (account) clearUiErrors(readError);
      },
    );

    const [conversations, writeConversations] = createStore<Record<string, ConversationState>>({});
    const rawAgentMessageBodies = new Map<string, string>();
    let queuedDeltas: ConversationDeltaEvent[] = [];
    let cancelDeltaFrame: (() => void) | undefined;

    function keepStreamingBodies(read: ConversationSnapshot | ConversationPage): void {
      if (read.activeTurnId === null) deleteAgentMessageBodies(rawAgentMessageBodies, read.agentId);
      for (const message of read.messages) {
        const key = agentMessageKey(read.agentId, message.id);
        if (message.author !== "user" && message.status === "streaming") rawAgentMessageBodies.set(key, message.text);
        else rawAgentMessageBodies.delete(key);
      }
    }

    function setConversations(update: (current: Record<string, ConversationState>) => void): void {
      flushConversationDeltas();
      writeConversations(update);
    }

    function updateConversation(agentId: string, update: (conversation: ConversationState) => void): void {
      setConversations((current) => {
        current[agentId] ??= { messages: [] };
        update(current[agentId]);
      });
    }

    function latestPageSize(agentId: string, remote: boolean) {
      if (!remote || (conversations[agentId]?.read?.unreadCount ?? 0) > 0) return LATEST_PAGE_SIZE;
      return REMOTE_LATEST_PAGE_SIZE;
    }

    const unreadReplies = createMemo(() =>
      Object.fromEntries(
        Object.entries(conversations).map(([id, conversation]) => [id, conversation.read?.unreadCount ?? 0]),
      ),
    );
    const agentUnreadReplies = createMemo(() => {
      const counts = { ...unreadReplies() };
      for (const [id, count] of Object.entries(agentTasks.unreadTotals())) counts[id] = (counts[id] ?? 0) + count;
      return counts;
    });
    const recentReplies = createMemo(() =>
      Object.fromEntries(
        Object.entries(conversations).map(([id, conversation]) => [id, conversation.recentReply === true]),
      ),
    );

    const pendingConversationSnapshots = new Map<string, ConversationSnapshot>();
    const agentChatsRetriedOnOpen = new Set<string>();
    const conversationPageRequests = new Map<string, number>();
    const conversationReadOperations = new Map<string, Promise<void>>();
    const heldUnreadAgentChats = new Set<string>();

    const runtimeReplyReads: MissingMessageReads = new Map();
    const sentMessageReads: MissingMessageReads = new Map();
    let runtimeRepliesToCheck: AgentRuntimeSnapshot["latestMessages"] = [];
    let cancelConversationFrame: (() => void) | undefined;
    let cancelRuntimeReplyFrame: (() => void) | undefined;

    function onNextFrame(run: () => void): () => void {
      if (document.visibilityState === "hidden") {
        const timer = setTimeout(run);
        return () => clearTimeout(timer);
      }
      const frame = requestAnimationFrame(run);
      return () => cancelAnimationFrame(frame);
    }

    function ownChatAttentionKey(agentId: string): string {
      const agent = agentList().find((candidate) => candidate.id === agentId);
      return attentionKey(agentId, agent?.threadId ?? null);
    }

    const activeMessages = createMemo(() => {
      const agent = activeAgent();
      if (!agent) return [];
      const prompt = pendingPrompts()[attentionKey(agent.id, agent.threadId)];
      const requestKey = prompt?.type === "prompt" ? promptRequestKey(prompt.turnId, prompt.requestId) : null;
      const messages = (conversations[agent.id]?.messages ?? []).filter(
        (message) =>
          message.questionPrompt?.resolution !== null &&
          (!requestKey || messagePromptRequestKey(message) !== requestKey),
      );
      return [...messages, ...(uiErrors()[agentConversationKey(activeServerId(), agent.id)] ?? [])];
    });

    function currentAgentThreadId(agentId: string): string | null | undefined {
      const agent = untrack(agentList).find((candidate) => candidate.id === agentId);
      return agent ? (agent.threadId ?? null) : undefined;
    }

    function applyOpenReadState(
      agentId: string,
      serverId: string,
      trackingKey: string,
      readState: ConversationReadState | undefined,
      latestMessageId: string | null,
      latestIncomingMessageId: string | null,
    ): void {
      agentChatsRetriedOnOpen.delete(agentId);
      const markReadOnOpen = agentChatsToMarkRead.delete(trackingKey);
      if (markReadOnOpen && (readState?.unreadCount ?? 0) > 0) {
        void markAgentMessagesRead(agentId, latestMessageId, serverId).catch((error) =>
          reportAutomaticReadFailure(agentId, error, serverId),
        );
      } else if (
        agentChatsToRetryRead.has(trackingKey) &&
        (readState?.unreadCount ?? 0) > 0 &&
        isAgentChatReadable(agentId)
      ) {
        if (latestIncomingMessageId) autoMarkAgentMessageRead(agentId, latestIncomingMessageId);
      }
    }

    function canReuseLoadedLocalConversation(agentId: string, expectedThreadId: string | null | undefined): boolean {
      const existing = conversations[agentId];
      if (existing?.loaded !== true || existing.loading === true || existing.loadError) return false;
      if (existing.windowMode !== "latest") return false;
      if (lacksOlderCursor(existing.page)) return false;
      if (staleLocalConversations.has(agentId)) return false;
      if (expectedThreadId !== undefined && existing.threadId !== expectedThreadId) return false;
      return true;
    }

    function storePrefetchedPage(agentId: string, entry: PrefetchedConversationPage): void {
      prefetchedConversationPages.delete(agentId);
      prefetchedConversationPages.set(agentId, entry);
      while (prefetchedConversationPages.size > PREFETCH_CACHE_LIMIT) {
        const oldest = prefetchedConversationPages.keys().next().value;
        if (oldest === undefined) break;
        prefetchedConversationPages.delete(oldest);
      }
    }

    function startConversationPrefetch(agentId: string, serverId: string, remote: boolean): Promise<void> {
      if (!scopeIsCurrent() || !agentId || agentId === untrack(activeAgentId)) return Promise.resolve();
      const existing = untrack(() => conversations[agentId]);
      if (existing?.loaded === true && !staleLocalConversations.has(agentId) && !lacksOlderCursor(existing.page)) {
        return Promise.resolve();
      }
      if (prefetchedConversationPages.has(agentId)) return Promise.resolve();
      const running = inFlightPrefetches.get(agentId);
      if (running && running.serverId === serverId) {
        return running.promise.then(
          () => undefined,
          () => undefined,
        );
      }
      const limit = untrack(() => latestPageSize(agentId, remote));
      const requestAtStart = conversationPageRequests.get(agentId);
      const promise = conversationPort().agent.readConversationPage(
        { agentId, anchor: { type: "latest" }, limit },
        serverId,
      );
      const entry: InFlightPrefetch = { serverId, limit, promise };
      inFlightPrefetches.set(agentId, entry);
      return promise
        .then((page) => {
          if (
            scopeIsCurrent() &&
            untrack(activeServerId) === serverId &&
            conversationPageRequests.get(agentId) === requestAtStart &&
            !untrack(() => conversations[agentId]?.loaded) &&
            !staleLocalConversations.has(agentId)
          ) {
            storePrefetchedPage(agentId, { page, limit });
            // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): its newest pictures
            // load ahead too, so the click shows them complete in their box.
            warmChatPictures(
              page.messages.slice(-PREFETCH_PICTURE_ROWS).flatMap((message) => message.attachments ?? []),
            );
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (inFlightPrefetches.get(agentId) === entry) inFlightPrefetches.delete(agentId);
        });
    }

    function prefetchAgentConversation(agentId: string): void {
      const server = untrack(activeServer);
      if (!server || !agentId || agentId === untrack(activeAgentId)) return;
      if (server.kind === "remote" && (server.state !== "online" || !untrack(signedInAccount))) return;
      void startConversationPrefetch(agentId, server.id, server.kind === "remote");
    }

    function invalidateConversation(agentId: string, revision: number): void {
      const prefetched = prefetchedConversationPages.get(agentId);
      if (prefetched && revision > prefetched.page.revision) {
        prefetchedConversationPages.delete(agentId);
      }
      const existing = conversations[agentId];
      if (existing && revision > (existing.revision ?? -1)) {
        staleLocalConversations.add(agentId);
      }
    }

    function noteQueueChanged(agentId: string): void {
      prefetchedConversationPages.delete(agentId);
      if (conversations[agentId]?.loaded) staleLocalConversations.add(agentId);
    }
    const lastRemoteReturnRefreshAt = new Map<string, number>();

    function refreshOpenRemoteChatOnReturn(): void {
      const server = activeServer();
      const agentId = activeAgentId();
      if (server?.kind !== "remote" || server.state !== "online" || !agentId || !isAgentChatOpen(agentId)) return;
      if (document.visibilityState !== "visible" || conversations[agentId]?.loaded !== true) return;
      const serverId = activeServerId();
      const trackingKey = agentConversationKey(serverId, agentId);
      const now = Date.now();
      if (now - (lastRemoteReturnRefreshAt.get(trackingKey) ?? 0) < REMOTE_RETURN_REFRESH_INTERVAL_MS) return;
      lastRemoteReturnRefreshAt.set(trackingKey, now);
      const pageRequest = conversationPageRequests.get(agentId) ?? 0;
      const readAtStart = conversations[agentId]?.read;
      const limit = latestPageSize(agentId, true);
      void conversationPort()
        .agent.readConversationPage({ agentId, anchor: { type: "latest" }, limit }, serverId)
        .then((page) => {
          if (!scopeIsCurrent() || conversationPageRequests.get(agentId) !== pageRequest) return;
          const { readState, ...pageWithoutReadState } = page;
          const readUnchanged = conversations[agentId]?.read === readAtStart;
          if (!applyConversationPage(readState && readUnchanged ? page : pageWithoutReadState, "latest", "latest"))
            return;
          updateConversation(agentId, (conversation) => {
            conversation.loadError = null;
          });
        })
        .catch(() => undefined);
    }

    function refreshOpenRemoteChatWhenVisible(): void {
      if (document.visibilityState === "visible") refreshOpenRemoteChatOnReturn();
    }

    createEffect(appFocused, (focused, previous) => {
      if (focused && previous === false) untrack(refreshOpenRemoteChatOnReturn);
    });

    createEffect(
      () => ({
        agentId: activeAgentId(),
        agentPhase: agentStatus().phase,
        openRevision: agentChatOpenRevision(),
        retryRevision: forcedRefreshRevision(),
        serverState: activeServer()?.state,
        sequence: activeServer()?.connectionSequence,
      }),
      (next, previous) => {
        if (
          previous &&
          next.agentId === previous.agentId &&
          next.agentPhase === previous.agentPhase &&
          next.openRevision === previous.openRevision &&
          next.retryRevision === previous.retryRevision &&
          next.serverState === previous.serverState &&
          next.sequence === previous.sequence
        ) {
          return;
        }
        const { agentId } = next;
        if (!agentId) return;
        const serverId = untrack(activeServerId);
        const trackingKey = agentConversationKey(serverId, agentId);
        const server = untrack(activeServer);
        if (server?.kind === "remote" && server.state !== "online") return;
        const forceRefresh =
          previous !== undefined &&
          (next.retryRevision !== previous.retryRevision ||
            next.agentPhase !== previous.agentPhase ||
            next.serverState !== previous.serverState ||
            next.sequence !== previous.sequence);
        const expectedThreadId = currentAgentThreadId(agentId);

        flushConversationDeltas();
        const pendingSnapshot = pendingConversationSnapshots.get(agentId);
        if (pendingSnapshot) {
          pendingConversationSnapshots.delete(agentId);
          applyConversation(pendingSnapshot, false);
        }

        // Fork (perf sw2x-prefetch): on a local server, live conversation/delta/invalidated events
        // keep loaded latest pages current, so revisiting a loaded chat skips the redundant IPC.
        if (
          server?.kind === "local" &&
          !forceRefresh &&
          untrack(() => canReuseLoadedLocalConversation(agentId, expectedThreadId))
        ) {
          const existing = untrack(() => conversations[agentId]);
          const messages = existing?.messages;
          applyOpenReadState(
            agentId,
            serverId,
            trackingKey,
            existing?.read,
            latestRealMessageId(messages),
            latestVisibleAgentMessageId(messages),
          );
          return;
        }

        const pageRequest = (conversationPageRequests.get(agentId) ?? 0) + 1;
        conversationPageRequests.set(agentId, pageRequest);
        const neededLimit = untrack(() => latestPageSize(agentId, server?.kind === "remote"));
        const prefetched = prefetchedConversationPages.get(agentId);
        if (prefetched) {
          prefetchedConversationPages.delete(agentId);
          if (untrack(() => prefetchedPageIsCurrent(prefetched.page, expectedThreadId))) {
            const applied = applyConversationPage(prefetched.page, "replace", "latest");
            if (server?.kind === "local" && !forceRefresh && applied && prefetched.limit >= neededLimit) {
              applyOpenReadState(
                agentId,
                serverId,
                trackingKey,
                prefetched.page.readState ?? untrack(() => conversations[agentId]?.read),
                prefetched.page.messages.at(-1)?.id ?? null,
                latestIncomingConversationMessage(prefetched.page.messages)?.id ?? null,
              );
              return;
            }
          }
        }

        const runningPrefetch = !forceRefresh ? inFlightPrefetches.get(agentId) : undefined;
        const openingChat =
          explicitlyOpenedAgentChatId() === agentId &&
          document.visibilityState === "visible" &&
          next.openRevision !== previous?.openRevision;
        const pagePromise =
          runningPrefetch && runningPrefetch.serverId === serverId && runningPrefetch.limit >= neededLimit
            ? runningPrefetch.promise
            : conversationPort().agent.readConversationPage(
                {
                  agentId,
                  anchor: { type: "latest" },
                  ...(openingChat ? { openingChat: true } : {}),
                  limit: neededLimit,
                },
                serverId,
              );

        updateConversation(agentId, (conversation) => {
          conversation.loading = true;
          conversation.loadError = null;
        });
        void pagePromise
          .then((page) => {
            if (!scopeIsCurrent() || conversationPageRequests.get(agentId) !== pageRequest) return;
            updateConversation(agentId, (conversation) => {
              conversation.loading = false;
            });
            const pageApplied = applyConversationPage(page, "replace", "latest");
            if (!pageApplied) {
              if (agentChatsToMarkRead.has(trackingKey)) {
                if (!agentChatsRetriedOnOpen.has(agentId)) {
                  agentChatsRetriedOnOpen.add(agentId);
                  setForcedRefreshRevision((current) => current + 1);
                } else {
                  agentChatsToMarkRead.delete(trackingKey);
                  markLatestVisibleAgentMessageRead(agentId, serverId);
                }
              }
              return;
            }
            applyOpenReadState(
              agentId,
              serverId,
              trackingKey,
              page.readState,
              page.messages.at(-1)?.id ?? null,
              latestIncomingConversationMessage(page.messages)?.id ?? null,
            );
          })
          .catch(() => {
            if (!scopeIsCurrent() || conversationPageRequests.get(agentId) !== pageRequest) return;
            updateConversation(agentId, (conversation) => {
              conversation.loading = false;
              conversation.loadError = currentText().t("server.connection.conversationFailed");
            });
            if (agentChatsToMarkRead.delete(trackingKey)) markLatestVisibleAgentMessageRead(agentId, serverId);
          });
      },
    );

    function prefetchedPageIsCurrent(page: ConversationPage, expectedThreadId?: string | null): boolean {
      const conversation = conversations[page.agentId];
      if (conversation?.loaded) return false;
      if (staleLocalConversations.has(page.agentId)) return false;
      if (expectedThreadId !== undefined && page.threadId !== expectedThreadId) return false;
      if (page.revision < (conversation?.revision ?? -1)) return false;
      const pageMessageIds = new Set(page.messages.map((message) => message.id));
      if (conversation?.messages.some((message) => !pageMessageIds.has(message.id))) return false;
      const pageTurnId = completedTurnByAgent.get(page.agentId) === page.activeTurnId ? null : page.activeTurnId;
      if ((activeTurns()[page.agentId] ?? null) !== pageTurnId) return false;
      const read = conversation?.read;
      return (
        !read ||
        !page.readState ||
        (read.unreadCount === page.readState.unreadCount &&
          read.firstUnreadMessageId === page.readState.firstUnreadMessageId)
      );
    }

    const prefetchKey = createMemo(() => {
      const server = activeServer();
      const agentId = activeAgentId();
      const account = signedInAccount();
      if (!server || !agentId) return "";
      if (server.kind === "remote" && (!account || server.state !== "online")) return "";
      if (conversations[agentId]?.loaded !== true) return "";
      const ids = agentList()
        .map((agent) => agent.id)
        .join("\0");
      return `${account ?? "local"}\n${server.kind}\n${server.id}\n${agentId}\n${ids}`;
    });

    createEffect(prefetchKey, (key) => {
      if (!key || typeof window.requestIdleCallback !== "function") return;
      const [, serverKind, serverId, agentId, ids = ""] = key.split("\n");
      if (!serverId || !agentId || !ids) return;
      const targetServerId = serverId;
      const remote = serverKind === "remote";

      const listedIds = ids.split("\0");
      const listed = new Set(listedIds);
      for (const cachedId of prefetchedConversationPages.keys()) {
        if (!listed.has(cachedId) || untrack(() => conversations[cachedId]?.loaded))
          prefetchedConversationPages.delete(cachedId);
      }
      const freeSlots = Math.max(0, PREFETCH_CACHE_LIMIT - prefetchedConversationPages.size);
      if (freeSlots === 0) return;

      const updatedById = new Map(untrack(agentList).map((agent) => [agent.id, agent.updatedAt ?? ""]));
      const candidates = listedIds
        .filter(
          (id) =>
            id !== agentId &&
            !prefetchedConversationPages.has(id) &&
            !inFlightPrefetches.has(id) &&
            !untrack(() => conversations[id]?.loaded),
        )
        .sort((left, right) => (updatedById.get(right) ?? "").localeCompare(updatedById.get(left) ?? ""))
        .slice(0, freeSlots);
      let stopped = false;
      let idle: number | undefined;

      function next(): void {
        const id = candidates.shift();
        if (stopped || !id) return;
        idle = window.requestIdleCallback(() => {
          if (stopped || !scopeIsCurrent()) return;
          void startConversationPrefetch(id, targetServerId, remote).finally(next);
        });
      }

      next();
      return () => {
        stopped = true;
        if (idle !== undefined) window.cancelIdleCallback(idle);
      };
    });

    function initializeConversation(agentId: string): void {
      updateConversation(agentId, (conversation) => {
        conversation.loaded = true;
      });
    }

    function removeConversation(agentId: string): void {
      setConversations((current) => {
        delete current[agentId];
      });
      deleteAgentMessageBodies(rawAgentMessageBodies, agentId);
      pendingConversationSnapshots.delete(agentId);
      conversationPageRequests.delete(agentId);
      prefetchedConversationPages.delete(agentId);
      inFlightPrefetches.delete(agentId);
      staleLocalConversations.delete(agentId);
      cachedPinnedMessages.delete(agentId);
      agentChatsRetriedOnOpen.delete(agentId);
      runtimeReplyReads.delete(agentId);
      sentMessageReads.delete(agentId);
    }

    function applyRuntimeMessages(messages: AgentRuntimeSnapshot["latestMessages"]): void {
      // Fork (prefetch): a prefetched page without a newer reply is stale, so the next open reads again.
      for (const message of messages) {
        const prefetched = prefetchedConversationPages.get(message.agentId);
        if (prefetched && !prefetched.page.messages.some((candidate) => candidate.id === message.id))
          prefetchedConversationPages.delete(message.agentId);
      }
      runtimeRepliesToCheck = messages;
      cancelRuntimeReplyFrame ??= onNextFrame(readMissingRuntimeReplies);
    }

    function readMissingRuntimeReplies(): void {
      cancelRuntimeReplyFrame = undefined;
      applyPendingConversations();
      const replies = runtimeRepliesToCheck;
      runtimeRepliesToCheck = [];
      for (const reply of replies) void readMissingMessages(reply.agentId, [reply.id], runtimeReplyReads);
    }

    function readMissingSentMessages(
      agentId: string,
      messageIds: readonly string[],
      sentSince: number,
    ): Promise<readonly string[]> {
      return readMissingMessages(agentId, messageIds, sentMessageReads, sentSince);
    }

    function readMissingMessages(
      agentId: string,
      messageIds: readonly string[],
      reads: MissingMessageReads,
      sentSince?: number,
    ): Promise<readonly string[]> {
      const conversation = conversations[agentId];
      if (conversation?.loaded !== true || conversation.windowMode === "around") return Promise.resolve([]);
      const loadedIds = new Set(conversation.messages.map((message) => message.id));
      const missing = messageIds.filter((messageId) => !loadedIds.has(messageId));
      if (missing.length === 0) return Promise.resolve([]);
      const key = missing.join("\n");
      const tried = reads.get(agentId);
      const attempts = tried?.messageId === key ? tried.attempts : 0;
      if (tried?.reading) return tried.reading;
      if (attempts >= RUNTIME_REPLY_READ_ATTEMPTS) return Promise.resolve([]);
      return readLatestPageFor(agentId, missing, attempts, reads, sentSince);
    }

    function readLatestPageFor(
      agentId: string,
      messageIds: readonly string[],
      attempts: number,
      reads: MissingMessageReads,
      sentSince: number | undefined,
    ): Promise<readonly string[]> {
      const messageId = messageIds.join("\n");
      const server = activeServer();
      if (server?.kind === "remote" && server.state !== "online") return Promise.resolve([]);
      const serverId = activeServerId();
      const request = conversationPageRequests.get(agentId) ?? 0;
      const finish = (failed: boolean) => {
        if (reads.get(agentId)?.messageId !== messageId) return;
        reads.set(agentId, { messageId, attempts: failed ? attempts + 1 : attempts, reading: null });
      };
      const reading = conversationPort()
        .agent.readConversationPage(
          { agentId, anchor: { type: "latest" }, limit: latestPageSize(agentId, server?.kind === "remote") },
          serverId,
        )
        .then((page) => {
          if (!scopeIsCurrent() || conversationPageRequests.get(agentId) !== request) {
            finish(false);
            return [];
          }
          const pageIds = new Set(page.messages.map((message) => message.id));
          const applied = messageIds.some((id) => pageIds.has(id)) && applyConversationPage(page, "latest", "latest");
          if (applied && agentId !== activeAgentId()) pruneInactiveAgentHistory(agentId);
          finish(!applied);
          return sentSince === undefined ? [] : absentSentMessageIds(page, messageIds, sentSince);
        })
        .catch(() => {
          finish(true);
          return [];
        });
      reads.set(agentId, { messageId, attempts, reading });
      return reading;
    }

    function applyConversationReads(reads: Record<string, ConversationReadState>): void {
      setConversations((current) => {
        for (const [agentId, conversation] of Object.entries(current)) {
          const read = reads[agentId];
          if (read === undefined) delete conversation.read;
          else conversation.read = read;
        }
        for (const [agentId, read] of Object.entries(reads)) {
          current[agentId] ??= { messages: [] };
          current[agentId].read = read;
        }
      });
    }

    function applyConversationReadState(agentId: string, state: ConversationReadState): void {
      updateConversation(agentId, (conversation) => {
        conversation.read = state;
      });
    }

    function requestConversationRead(agentId: string, explicit = false): void {
      const trackingKey = agentConversationKey(activeServerId(), agentId);
      if (explicit) heldUnreadAgentChats.delete(trackingKey);
      else if (heldUnreadAgentChats.has(trackingKey)) return;
      if (explicit) autoReadAgentMessages.delete(trackingKey);
      agentChatsToMarkRead.add(trackingKey);
      agentChatsRetriedOnOpen.delete(agentId);
      setAgentChatOpenRevision((current) => current + 1);
    }

    function clearRecentReplies(): void {
      setConversations((current) => {
        for (const conversation of Object.values(current)) conversation.recentReply = false;
      });
    }

    function scheduleConversation(snapshot: ConversationSnapshot) {
      flushConversationDeltas();
      const agentId = snapshot.agentId;
      const appliedRevision = conversations[agentId]?.revision ?? -1;
      const pending = pendingConversationSnapshots.get(agentId);
      const pendingRevision = pending?.revision ?? -1;
      if (snapshot.revision < Math.max(appliedRevision, pendingRevision)) return;
      keepStreamingBodies(snapshot);
      pendingConversationSnapshots.set(agentId, snapshot);
      cancelConversationFrame ??= onNextFrame(applyPendingConversations);
    }

    function applyPendingConversations(): void {
      cancelConversationFrame?.();
      cancelConversationFrame = undefined;
      flushConversationDeltas();
      const snapshots = [...pendingConversationSnapshots.values()];
      pendingConversationSnapshots.clear();
      for (const pendingSnapshot of snapshots) {
        applyConversation(pendingSnapshot, isAgentChatReadable(pendingSnapshot.agentId));
      }
    }

    function isAgentChatOpen(agentId: string): boolean {
      return (
        !agentSetupOpen() &&
        !activeDirectMemberId() &&
        !channels.state.selectedId &&
        !windowPage.conversationCovered() &&
        activeAgent()?.id === agentId
      );
    }

    function isAgentChatReadable(agentId: string): boolean {
      return (
        appFocused() &&
        isAgentChatOpen(agentId) &&
        !heldUnreadAgentChats.has(agentConversationKey(activeServerId(), agentId))
      );
    }

    function markLatestVisibleAgentMessageRead(agentId: string, serverId: string): void {
      flushConversationDeltas();
      const latestMessageId = latestVisibleAgentMessageId(conversations[agentId]?.messages);
      if (!latestMessageId) return;
      if (autoReadAgentMessages.get(agentConversationKey(serverId, agentId))?.messageId === latestMessageId) return;
      void markAgentMessagesRead(agentId, latestMessageId, serverId).catch((error) =>
        reportAutomaticReadFailure(agentId, error, serverId),
      );
    }

    function reportAutomaticReadFailure(agentId: string, error: unknown, serverId: string): void {
      if (isConnectionDrop(error)) {
        agentChatsToRetryRead.add(agentConversationKey(serverId, agentId));
        return;
      }
      appendUiError(agentId, error, currentText().t("chat.errorStatus.readState"), serverId);
    }

    function refreshAgentReadStateAfterFailure(
      agentId: string,
      messageId: string,
      serverId: string,
      minimumRevision: number,
      fallbackState: ConversationReadState | null,
    ): void {
      flushConversationDeltas();
      const trackingKey = agentConversationKey(serverId, agentId);
      const conversationAtStart = conversations[agentId];
      const applyFallback = () => {
        if (!scopeIsCurrent() || autoReadAgentMessages.has(trackingKey) || !fallbackState) return;
        const latest = conversations[agentId]?.read;
        if (latest?.unreadCount === 0 && latest.throughMessageId === messageId) {
          applyConversationReadState(agentId, fallbackState);
        }
      };
      void conversationPort()
        .agent.readConversationPage({ agentId, anchor: { type: "latest" }, limit: 1 }, serverId)
        .then((page) => {
          if (
            !scopeIsCurrent() ||
            conversations[agentId] !== conversationAtStart ||
            autoReadAgentMessages.has(trackingKey) ||
            page.revision < minimumRevision ||
            !page.readState
          ) {
            applyFallback();
            return;
          }
          applyConversationReadState(agentId, page.readState);
        })
        .catch(applyFallback);
    }

    function autoMarkAgentMessageRead(agentId: string, messageId: string, optimisticallyClearUnread = false): void {
      flushConversationDeltas();
      const serverId = activeServerId();
      const trackingKey = agentConversationKey(serverId, agentId);
      if (heldUnreadAgentChats.has(trackingKey)) return;
      const decision = decideAgentAutoRead({
        messageId,
        current: conversations[agentId]?.read,
        tracked: autoReadAgentMessages.get(trackingKey),
        optimisticallyClearUnread,
        explicitlyOpened: explicitlyOpenedAgentChatId() === agentId,
        retryingRead: agentChatsToRetryRead.has(trackingKey),
      });
      if (decision.kind === "deferred") return;
      if (decision.kind === "retained") {
        if (decision.state) applyConversationReadState(agentId, decision.state);
        return;
      }
      agentChatsToRetryRead.delete(trackingKey);
      const optimisticState = decision.optimisticState;
      autoReadAgentMessages.set(trackingKey, { messageId, status: "pending", optimisticState });
      if (optimisticState) applyConversationReadState(agentId, optimisticState);
      void markAgentMessagesRead(agentId, messageId, serverId, (state) => {
        if (autoReadAgentMessages.get(trackingKey)?.messageId !== messageId) return;
        autoReadAgentMessages.set(trackingKey, { messageId, status: "succeeded", state });
      }).catch((error) => {
        if (autoReadAgentMessages.get(trackingKey)?.messageId !== messageId) return;
        autoReadAgentMessages.delete(trackingKey);
        agentChatsToRetryRead.add(trackingKey);
        if (!scopeIsCurrent()) return;
        refreshAgentReadStateAfterFailure(
          agentId,
          messageId,
          serverId,
          conversations[agentId]?.revision ?? -1,
          decision.rollbackState,
        );
        reportAutomaticReadFailure(agentId, error, serverId);
      });
    }

    function applyConversationDelta(event: ConversationDeltaEvent) {
      queuedDeltas.push(event);
      cancelDeltaFrame ??= onNextFrame(flushConversationDeltas);
    }

    function deltaApplies(event: ConversationDeltaEvent): boolean {
      if (event.revision <= (conversations[event.agentId]?.revision ?? -1)) return false;
      const pendingSnapshot = pendingConversationSnapshots.get(event.agentId);
      return !pendingSnapshot || event.revision > pendingSnapshot.revision;
    }

    function flushConversationDeltas(): void {
      cancelDeltaFrame?.();
      cancelDeltaFrame = undefined;
      if (queuedDeltas.length === 0) return;
      const events = queuedDeltas;
      queuedDeltas = [];
      let joined: ConversationDeltaEvent | undefined;
      for (const event of events) {
        if (
          joined &&
          joined.agentId === event.agentId &&
          joined.messageId === event.messageId &&
          event.revision > joined.revision
        ) {
          joined = {
            ...joined,
            revision: event.revision,
            delta: joined.delta + event.delta,
            ...(event.itemType === undefined ? {} : { itemType: event.itemType }),
          };
          continue;
        }
        if (joined) applyDeltaNow(joined);
        joined = deltaApplies(event) ? event : undefined;
      }
      if (joined) applyDeltaNow(joined);
    }

    function applyDeltaNow(event: ConversationDeltaEvent) {
      rendererPerfCount("conversation.applyDelta");
      if (event.revision <= (conversations[event.agentId]?.revision ?? -1)) return;
      const pendingSnapshot = pendingConversationSnapshots.get(event.agentId);
      if (pendingSnapshot) {
        if (event.revision <= pendingSnapshot.revision) return;
        pendingConversationSnapshots.delete(event.agentId);
        applyConversation(pendingSnapshot, isAgentChatReadable(event.agentId));
      }
      const messageKey = agentMessageKey(event.agentId, event.messageId);
      prefetchedConversationPages.delete(event.agentId);
      const animate = conversations[event.agentId]?.loaded === true;
      let appended = false;
      updateConversation(event.agentId, (conversation) => {
        conversation.revision = event.revision;
        if (conversation.loaded !== true) conversation.loaded = true;
        const messages = conversation.messages;
        const existing = messages.findLast((message) => message.id === event.messageId);
        const thinking = existing
          ? undefined
          : messages.find((message) => message.kind === "thinking" && message.itemIds?.includes(event.messageId));
        const thinkingItemIndex = thinking?.itemIds?.indexOf(event.messageId) ?? -1;
        const rawBody =
          (rawAgentMessageBodies.get(messageKey) ??
            existing?.body ??
            (thinkingItemIndex >= 0 ? thinking?.items?.[thinkingItemIndex] : "") ??
            "") + event.delta;
        rawAgentMessageBodies.set(messageKey, rawBody);
        const cleanedBody = cleanAgentMessageText(rawBody);
        rendererPerfCount("conversation.cleanTextChars", rawBody.length);
        const foldCommentary = (baseMessages: typeof messages, replaceMessages: boolean) => {
          const turnThinking = baseMessages.findLast(
            (candidate) => candidate.kind === "thinking" && candidate.turnId === event.turnId,
          );
          if (turnThinking) {
            const existingItems = turnThinking.items ?? [];
            updateStored(turnThinking, {
              ...turnThinking,
              streaming: true,
              items: [...existingItems, cleanedBody],
              itemIds: [...(turnThinking.itemIds ?? []), event.messageId],
              itemCreatedAt: [...(turnThinking.itemCreatedAt ?? []), event.createdAt],
              itemStreaming: [...existingItems.map((_, index) => turnThinking.itemStreaming?.[index] ?? false), true],
            });
            if (replaceMessages) conversation.messages = baseMessages;
          } else {
            const thinkingMessage = createStoredMessage({
              id: `thinking:${event.turnId}`,
              turnId: event.turnId,
              author: "agent",
              body: "",
              time: formatMessageTime(event.createdAt),
              createdAt: event.createdAt,
              streaming: true,
              itemType: "commentary",
              kind: "thinking",
              items: [cleanedBody],
              itemIds: [event.messageId],
              itemCreatedAt: [event.createdAt],
              itemStreaming: [true],
              animate,
            });
            conversation.messages = [...baseMessages, thinkingMessage];
          }
          if (event.agentId !== activeAgentId()) trimToLatestPage(conversation);
        };
        if (existing) {
          if (event.itemType === "commentary") {
            foldCommentary(
              messages.filter((message) => message !== existing),
              true,
            );
            return;
          }
          updateStored(existing, {
            ...existing,
            body: cleanedBody,
            streaming: true,
            ...(event.itemType !== undefined && existing.itemType === undefined ? { itemType: event.itemType } : {}),
          });
          return;
        }
        if (thinking && thinkingItemIndex >= 0) {
          const items = [...(thinking.items ?? [])];
          items[thinkingItemIndex] = cleanedBody;
          const itemStreaming = items.map((_, index) =>
            index === thinkingItemIndex ? true : (thinking.itemStreaming?.[index] ?? false),
          );
          updateStored(thinking, { ...thinking, items, itemStreaming, streaming: true });
          return;
        }
        if (event.itemType === "commentary") {
          foldCommentary(messages, false);
          return;
        }
        const message = createStoredMessage({
          id: event.messageId,
          turnId: event.turnId,
          author: "agent",
          body: cleanedBody,
          time: formatMessageTime(event.createdAt),
          createdAt: event.createdAt,
          streaming: true,
          ...(event.itemType === undefined ? {} : { itemType: event.itemType }),
          animate,
          kind: "text",
        });
        appended = true;
        conversation.messages = [...messages, message];
        if (event.agentId !== activeAgentId()) trimToLatestPage(conversation, readingRowOf(event.agentId));
      });
      if (appended) {
        const readState = conversations[event.agentId]?.read;
        if (isAgentChatReadable(event.agentId)) {
          autoMarkAgentMessageRead(event.agentId, event.messageId);
        } else if (readState) {
          applyConversationReadState(event.agentId, {
            ...readState,
            unreadCount: readState.unreadCount + 1,
            firstUnreadMessageId: readState.firstUnreadMessageId ?? event.messageId,
          });
        }
      }
    }

    function applyConversation(snapshot: ConversationSnapshot, markNewMessagesRead = false) {
      const agentId = snapshot.agentId;
      if (snapshot.revision < (conversations[agentId]?.revision ?? -1)) return;
      prefetchedConversationPages.delete(agentId);
      staleLocalConversations.delete(agentId);
      const initialLoad = conversations[agentId]?.loaded !== true;
      const inactive = agentId !== activeAgentId();
      const windowMode = conversations[agentId]?.windowMode ?? "latest";
      const sourceMessages =
        inactive && windowMode === "latest" && snapshot.messages.length > INACTIVE_SNAPSHOT_TAIL
          ? snapshot.messages.slice(-INACTIVE_SNAPSHOT_TAIL)
          : snapshot.messages;
      const activeTurnId = completedTurnByAgent.get(agentId) === snapshot.activeTurnId ? null : snapshot.activeTurnId;
      const liveCards = liveWorkCards(snapshot.messages, snapshot.agentId);
      updateConversation(agentId, (conversation) => {
        conversation.threadId = snapshot.threadId;
        conversation.revision = snapshot.revision;
        conversation.loaded = true;
        const previousCards = conversation.liveCards ?? [];
        if (
          previousCards.length !== liveCards.length ||
          previousCards.some((card, index) => {
            const next = liveCards[index];
            return !next || !agentMessagesEqual(card, next);
          })
        )
          conversation.liveCards = liveCards;
        const previous = conversation.messages;
        const previousById = new Map(previous.map((message) => [message.id, message]));
        // Fork (perf F5): an unchanged message keeps its object between chat events (agent-event-hub.ts),
        // so it keeps its projected row too, and the row is not compared again below.
        const key = projectionKey();
        const allMappedMessages = toAgentMessages(
          sourceMessages,
          snapshot.agentId,
          (message) => projectedAgentMessage(message, snapshot.agentId, key),
          HOLD_STARTING,
        );
        const capped =
          snapshot.messages.length >= CONVERSATION_SNAPSHOT_MESSAGE_LIMIT || conversation.page?.hasOlder === true;
        const mappedMessages = snapshotRows(previous, allMappedMessages, sourceMessages, {
          mode: windowMode,
          capped,
          whole: !capped && sourceMessages === snapshot.messages,
          activeTurnId,
        });
        const next = mappedMessages.map((mapped) => {
          const existing = previousById.get(mapped.id);
          if (!existing) return createStoredMessage({ ...mapped, animate: !initialLoad }, mapped);
          if (storedFrom(existing, mapped)) return existing;
          if (!agentMessagesEqual(existing, mapped))
            updateStored(
              existing,
              existing.animate === undefined ? { ...mapped } : { ...mapped, animate: existing.animate },
              mapped,
            );
          else markStoredFrom(existing, mapped);
          return existing;
        });
        if (previous.length === next.length && previous.every((message, index) => message === next[index])) {
          return;
        }
        conversation.messages = next;
        if (!inactive) return;
        trimToLatestPage(conversation, readingRowOf(snapshot.agentId));
        if (sourceMessages !== snapshot.messages) conversation.page = { hasOlder: true, olderCursor: null };
      });
      const presentedRequestKey = presentedPromptResolutions()[agentId];
      const promptKey = ownChatAttentionKey(agentId);
      const pendingPrompt = pendingPrompts()[promptKey];
      const pendingRequestKey =
        pendingPrompt?.type === "prompt" ? promptRequestKey(pendingPrompt.turnId, pendingPrompt.requestId) : null;
      const submittedRequestKey = submittedPromptRequests()[agentId];
      const resolvedPendingPrompt =
        pendingRequestKey !== null &&
        snapshot.messages.some(
          (message) =>
            messagePromptRequestKey(message) === pendingRequestKey && message.questionPrompt?.resolution !== null,
        );
      if (
        presentedRequestKey &&
        snapshot.messages.some(
          (message) =>
            messagePromptRequestKey(message) === presentedRequestKey && message.questionPrompt?.resolution !== null,
        )
      ) {
        setPendingPrompts((current) => ({ ...current, [promptKey]: undefined }));
        setPresentedPromptResolutions((current) => ({ ...current, [agentId]: undefined }));
        setSubmittedPromptRequests((current) => ({ ...current, [agentId]: undefined }));
      } else if (
        resolvedPendingPrompt &&
        (activeAgent()?.id !== agentId || !submittedRequestKey || submittedRequestKey !== pendingRequestKey)
      ) {
        setPendingPrompts((current) => ({ ...current, [promptKey]: undefined }));
        setPresentedPromptResolutions((current) => ({ ...current, [agentId]: undefined }));
        setSubmittedPromptRequests((current) => ({ ...current, [agentId]: undefined }));
      }
      setActiveTurns((current) =>
        current[agentId] === activeTurnId ? current : { ...current, [agentId]: activeTurnId },
      );
      setTurnProgress((current) => {
        const progress = current[agentId];
        if (progress && progress.turnId !== snapshot.activeTurnId) delete current[agentId];
      });
      const readState = conversations[agentId]?.read;
      const latestIncomingMessage = markNewMessagesRead
        ? latestIncomingConversationMessage(snapshot.messages)
        : undefined;
      if (latestIncomingMessage) {
        autoMarkAgentMessageRead(agentId, latestIncomingMessage.id);
      } else if (readState) {
        applyConversationReadState(agentId, readStateForMessages(readState, snapshot.messages));
      }
    }

    function keepOlderHistoryPlace(page: ConversationPage): void {
      const conversation = conversations[page.agentId];
      if (!conversation || !lacksOlderCursor(conversation.page)) return;
      const mapped = toAgentMessages(page.messages, page.agentId, undefined, HOLD_STARTING);
      const first = conversation.messages[0];
      const start = first ? mapped.findIndex((message) => message.id === first.id) : -1;
      if (start === -1 && !conversation.messages.some((message) => message.id === mapped[0]?.id)) return;
      // Fork ("Replies stay in a long turn"): the steps row of a turn that the page holds only a part
      // of keeps the loaded items of the rest.
      const older = pageRows(conversation.messages, mapped.slice(0, Math.max(start, 0)), page.messages).map((message) =>
        createStoredMessage({ ...message, animate: false }),
      );
      updateConversation(page.agentId, (current) => {
        current.messages = placeTurnStepRows(mergeConversationPage(current.messages, older, "older"));
        const replies = mergeReplyOriginals(page, pageReferences(page), current);
        current.references = replies.references;
        current.missingReferences = replies.missingReferences;
        current.page = page.pageInfo;
      });
    }

    function applyConversationPage(
      page: ConversationPage,
      requestedMerge: "replace" | "older" | "latest",
      windowMode?: "latest" | "around",
    ): boolean {
      flushConversationDeltas();
      if (page.revision < (conversations[page.agentId]?.revision ?? -1)) {
        if (requestedMerge !== "older") keepOlderHistoryPlace(page);
        return false;
      }
      prefetchedConversationPages.delete(page.agentId);
      if (requestedMerge !== "older") staleLocalConversations.delete(page.agentId);
      // Fork ("Replies stay in a long turn"): a snapshot that waits for the next frame and is not newer
      // than this page applies first, so the page meets the messages that the host sent before it.
      const pendingSnapshot = pendingConversationSnapshots.get(page.agentId);
      if (requestedMerge !== "older" && pendingSnapshot && pendingSnapshot.revision <= page.revision) {
        pendingConversationSnapshots.delete(page.agentId);
        applyConversation(pendingSnapshot, isAgentChatReadable(page.agentId));
      }
      let appliedMerge = requestedMerge;
      keepStreamingBodies(page);
      const mapped = toAgentMessages(page.messages, page.agentId, undefined, HOLD_STARTING);
      updateConversation(page.agentId, (conversation) => {
        const currentMessages = conversation.messages;
        const currentById = new Map(currentMessages.map((message) => [message.id, message]));
        // Fork ("Replies stay in a long turn"): a page can hold only a part of a long turn.
        const pageMessages = pageRows(currentMessages, mapped, page.messages).map((message) => {
          const stored = currentById.get(message.id);
          if (!stored) return createStoredMessage({ ...message, animate: false });
          if (!agentMessagesEqual(stored, message))
            updateStored(stored, stored.animate === undefined ? message : { ...message, animate: stored.animate });
          return stored;
        });
        const { messages, merge, keepsWindow, keepsOlder } = pageWindow(currentMessages, pageMessages, page, {
          requestedMerge,
          windowMode,
          loadedWindowMode: conversation.windowMode,
          loadedRevision: conversation.revision,
          trimmed: lacksOlderCursor(conversation.page),
        });
        appliedMerge = merge;
        conversation.messages = messages;
        const replies = mergeReplyOriginals(page, pageReferences(page), merge === "replace" ? undefined : conversation);
        conversation.references = replies.references;
        conversation.missingReferences = replies.missingReferences;
        if (!keepsOlder) conversation.page = page.pageInfo;
        if (windowMode && !keepsWindow) conversation.windowMode = windowMode;
        conversation.threadId = page.threadId;
        conversation.revision = page.revision;
        conversation.loaded = true;
      });
      if (appliedMerge === "latest")
        for (const messageId of openExchangesOutside(conversations[page.agentId]?.messages ?? [], page.messages))
          refreshOpenExchange(page.agentId, messageId);
      const pageActiveTurnId = completedTurnByAgent.get(page.agentId) === page.activeTurnId ? null : page.activeTurnId;
      setActiveTurns((current) =>
        current[page.agentId] === pageActiveTurnId ? current : { ...current, [page.agentId]: pageActiveTurnId },
      );
      if (page.readState && requestedMerge !== "older") {
        const trackedAutoRead = autoReadAgentMessages.get(agentConversationKey(activeServerId(), page.agentId));
        const latestIncomingMessage = latestIncomingConversationMessage(page.messages);
        const retainedState =
          trackedAutoRead && trackedAutoRead.messageId === latestIncomingMessage?.id
            ? retainedAutoReadState(trackedAutoRead)
            : null;
        applyConversationReadState(page.agentId, retainedState ?? page.readState);
      }
      return true;
    }

    const openExchangeReads = new Map<string, { again: boolean }>();

    function refreshOpenExchange(agentId: string, messageId: string): void {
      const key = agentMessageKey(agentId, messageId);
      const running = openExchangeReads.get(key);
      if (running) {
        running.again = true;
        return;
      }
      const read = { again: true };
      openExchangeReads.set(key, read);
      void (async () => {
        try {
          while (read.again && scopeIsCurrent()) {
            read.again = false;
            const page = await conversationPort().agent.readConversationPage({
              agentId,
              anchor: { type: "around", messageId },
              limit: 1,
            });
            const message = page.messages.find((candidate) => candidate.id === messageId);
            if (!scopeIsCurrent() || !message) return;
            const fresh = toAgentMessage(message, agentId);
            updateConversation(agentId, (conversation) => {
              const stored = conversation.messages.find((candidate) => candidate.id === messageId);
              if (stored && page.revision >= (conversation.revision ?? -1) && !agentMessagesEqual(stored, fresh))
                updateStored(stored, stored.animate === undefined ? fresh : { ...fresh, animate: stored.animate });
            });
          }
        } finally {
          openExchangeReads.delete(key);
        }
      })().catch(() => undefined);
    }

    async function loadOlderAgentMessages(agentId = activeAgent()?.id): Promise<void> {
      if (!agentId || conversations[agentId]?.olderLoading) return;
      const pageInfo = conversations[agentId]?.page;
      if (!pageInfo?.hasOlder || !pageInfo.olderCursor) return;
      const cursor = pageInfo.olderCursor;
      const conversationAtStart = conversations[agentId];
      const requestVersion = conversationPageRequests.get(agentId);
      const requestIsCurrent = () =>
        scopeIsCurrent() &&
        conversationPageRequests.get(agentId) === requestVersion &&
        conversations[agentId] !== undefined;
      updateConversation(agentId, (conversation) => {
        conversation.olderLoading = true;
        conversation.olderError = null;
      });
      try {
        const page = await conversationPort().agent.readConversationPage({
          agentId,
          anchor: { type: "before", cursor },
          limit: 50,
        });
        if (!requestIsCurrent()) return;
        if (conversations[agentId]?.page?.olderCursor !== cursor) return;
        applyConversationPage(page, "older");
      } catch (error) {
        if (!requestIsCurrent()) return;
        updateConversation(agentId, (conversation) => {
          const text = currentText();
          conversation.olderError = text.errorMessage(error, text.t("chat.history.olderFailed"));
        });
      } finally {
        if (scopeIsCurrent() && conversations[agentId] === conversationAtStart) {
          updateConversation(agentId, (conversation) => {
            conversation.olderLoading = false;
          });
        }
      }
    }

    const searchVisibleAgentMessages = createVisibleMessageSearch();
    async function searchAgentMessages(
      agentId: string,
      query: string,
    ): Promise<{ messageIds: string[]; total: number }> {
      const analytics = desktopAnalytics.scope();
      try {
        const page = await searchVisibleAgentMessages((cursor) =>
          conversationPort().agent.searchConversationMessages({
            query,
            agentId,
            limit: 100,
            ...(cursor ? { cursor } : {}),
          }),
        );
        analytics.track("search_action", { scope: "agent", result: "succeeded", result_count: page.total });
        return { messageIds: page.results.map((result) => result.message.id), total: page.total };
      } catch (error) {
        analytics.track("search_action", { scope: "agent", result: "failed", failure_code: "search_failed" });
        throw error;
      }
    }

    function searchAgentThreadMessages(agentId: string, query: string): Promise<ComposerThreadMessageMatch[]> {
      return collectThreadMessageMatches((cursor) =>
        conversationPort().agent.searchConversationMessages({
          query,
          agentId,
          ...(cursor ? { cursor } : {}),
          limit: THREAD_MESSAGE_SEARCH_PAGE_LIMIT,
          includeSideThreads: true,
        }),
      );
    }

    function pruneInactiveAgentHistory(agentId: string): void {
      flushConversationDeltas();
      const messages = conversations[agentId]?.messages;
      if (!messages || messages.length <= INACTIVE_PRUNE_THRESHOLD) return;
      updateConversation(agentId, (conversation) => trimToLatestPage(conversation, readingRowOf(agentId)));
    }

    function releasesOlderMessages(agentId: string): boolean {
      const conversation = conversations[agentId];
      if (!conversation?.loaded || conversation.loading || conversation.olderLoading || activeTurns()[agentId]) {
        return false;
      }
      if (conversation.windowMode === "around" || (conversation.read?.unreadCount ?? 0) > 0) return false;
      return conversation.messages.length > OPEN_CHAT_RETAINED_MESSAGES;
    }

    async function releaseOlderAgentMessages(
      stillAtLatest: () => boolean,
      oldestMessageInView: string | undefined,
      agentId = activeAgent()?.id,
    ): Promise<void> {
      if (!agentId || !releasesOlderMessages(agentId)) return;
      const request = conversationPageRequests.get(agentId);
      const page = await conversationPort()
        .agent.readConversationPage({
          agentId,
          anchor: { type: "latest" },
          limit: latestPageSize(agentId, activeServer()?.kind === "remote"),
        })
        .catch(() => null);
      if (!page || !scopeIsCurrent() || conversationPageRequests.get(agentId) !== request) return;
      if (!stillAtLatest() || activeAgent()?.id !== agentId || !releasesOlderMessages(agentId)) return;
      if (oldestMessageInView && !page.messages.some((message) => message.id === oldestMessageInView)) return;
      applyConversationPage(page, "replace", "latest");
    }

    async function loadLatestAgentMessages(agentId: string): Promise<void> {
      const request = (conversationPageRequests.get(agentId) ?? 0) + 1;
      conversationPageRequests.set(agentId, request);
      for (let attempt = 0; attempt < LEAVE_OLD_MESSAGES_READ_ATTEMPTS; attempt += 1) {
        const page = await conversationPort().agent.readConversationPage({
          agentId,
          anchor: { type: "latest" },
          limit: latestPageSize(agentId, activeServer()?.kind === "remote"),
        });
        if (!scopeIsCurrent() || conversationPageRequests.get(agentId) !== request) return;
        const applied = applyConversationPage(page, "replace", "latest");
        if (applied || conversations[agentId]?.windowMode !== "around") return;
      }
    }

    async function loadAgentMessagePage(agentId: string, messageId: string): Promise<ConversationPage | null> {
      const request = (conversationPageRequests.get(agentId) ?? 0) + 1;
      conversationPageRequests.set(agentId, request);
      const page = await conversationPort().agent.readConversationPage({
        agentId,
        anchor: { type: "around", messageId },
        limit: 50,
      });
      if (conversationPageRequests.get(agentId) !== request || !scopeIsCurrent()) return null;
      if (!page.messages.some((message) => message.id === messageId)) {
        throw new Error(currentText().t("chat.messageUnavailable"));
      }
      applyConversationPage(page, "replace", "around");
      return page;
    }

    function markReplyCompleted(agentId: string) {
      clearRecentReply(agentId);
      if (appFocused()) return;
      updateConversation(agentId, (conversation) => {
        conversation.recentReply = true;
      });
    }

    function clearRecentReply(agentId: string) {
      if (!conversations[agentId]?.recentReply) return;
      updateConversation(agentId, (conversation) => {
        conversation.recentReply = false;
      });
    }

    async function sendMessage(
      body: string,
      attachmentDraftIds: string[],
      replyToMessageId: string | null,
      target?: { agentId: string; serverId: string },
      clientMessageId?: string,
      voiceRecordingDraftId?: string,
      queue?: boolean,
      spoken?: boolean,
    ): Promise<AgentSendMessageResult> {
      const agentId = target?.agentId ?? activeAgent()?.id;
      const serverId = target?.serverId ?? activeServerId();
      if (!agentId || (!body.trim() && attachmentDraftIds.length === 0 && !voiceRecordingDraftId))
        return { error: currentText().t("chat.errorStatus.send") };
      return sendMessageToAgent(
        agentId,
        body,
        attachmentDraftIds,
        replyToMessageId,
        serverId,
        clientMessageId,
        voiceRecordingDraftId,
        queue,
        spoken,
      );
    }

    async function sendMessageToAgent(
      agentId: string,
      body: string,
      attachmentDraftIds: string[],
      replyToMessageId: string | null = null,
      serverId = activeServerId(),
      clientMessageId?: string,
      voiceRecordingDraftId?: string,
      queue?: boolean,
      spoken?: boolean,
    ): Promise<AgentSendMessageResult> {
      const analytics = desktopAnalytics.scope();
      const properties = analyticsAgentProperties(agentId);
      const attachmentKinds = takeAttachmentKinds(attachmentDraftIds);
      try {
        const input = {
          agentId,
          text: body.trim(),
          attachmentDraftIds,
          ...(replyToMessageId ? { replyToMessageId } : {}),
          ...(clientMessageId ? { clientMessageId } : {}),
          ...(voiceRecordingDraftId ? { voiceRecordingDraftId } : {}),
          // Fork: only this computer's host knows the flag; a remote host steers by its own mode.
          ...(queue && serverId === LOCAL_SERVER_ID ? { queue: true as const } : {}),
          ...(spoken ? { spoken } : {}),
        };
        noteAgentRequest(serverId, agentId);
        const sender = signedInAccount();
        const receipt = await conversationPort().agent.sendMessage(input, serverId);
        if (!landingPreview) noteLicenseReminderSend(sender, serverId);
        const errorKey = agentConversationKey(serverId, agentId);
        setUiErrors((current) => ({ ...current, [errorKey]: [] }));
        analytics.track("message_send", {
          ...(properties ?? {}),
          channel: "agent",
          attachment_count: attachmentDraftIds.length,
          attachment_kinds: attachmentKinds,
          is_reply: replyToMessageId !== null,
          result: "succeeded",
          delivery_count: receipt.deliveries.length,
        });
        noteAgentMessageSent();
        noteSocialFollowMessageSent();
        const messageId = receipt.deliveries[0]?.id ?? receipt.messageId;
        markAgentMessagesRead(agentId, messageId, serverId).catch((error: unknown) => {
          reportAutomaticReadFailure(agentId, error, serverId);
        });
        return { messageId };
      } catch (error) {
        analytics.track("message_send", {
          ...(properties ?? {}),
          channel: "agent",
          attachment_count: attachmentDraftIds.length,
          attachment_kinds: attachmentKinds,
          is_reply: replyToMessageId !== null,
          result: "failed",
          failure_code: "send_failed",
        });
        const { t, errorMessage } = currentText();
        return { error: errorMessage(error, t("chat.errorStatus.send")) };
      }
    }

    async function markAgentMessagesRead(
      agentId = activeAgent()?.id,
      throughMessageId?: string | null,
      serverId = activeServerId(),
      onSuccess?: (state: ConversationReadState) => void,
    ): Promise<void> {
      if (!agentId || !scopeIsCurrent()) return;
      flushConversationDeltas();
      const requestKey = agentConversationKey(serverId, agentId);
      heldUnreadAgentChats.delete(requestKey);
      const conversationAtStart = conversations[agentId];
      const visibleMessageIdAtStart = latestVisibleAgentMessageId(conversations[agentId]?.messages);
      const boundary =
        throughMessageId ??
        visibleMessageIdAtStart ??
        conversations[agentId]?.messages
          ?.filter((message) => !message.id.startsWith("thinking:") && !message.id.startsWith("ui-"))
          .at(-1)?.id ??
        null;
      const previousOperation = conversationReadOperations.get(requestKey) ?? Promise.resolve();
      const operation: Promise<void> = previousOperation
        .catch(() => undefined)
        .then(async () => {
          const state: ConversationReadState = await conversationPort().agent.markConversationRead(
            {
              agentId,
              throughMessageId: boundary,
            },
            serverId,
          );
          agentChatsToRetryRead.delete(requestKey);
          clearUiErrors(currentText().t("chat.errorStatus.readState"), requestKey);
          flushConversationDeltas();
          const nextState = isAgentChatReadable(agentId)
            ? state
            : preserveKnownAgentUnread(state, boundary, conversations[agentId]?.messages ?? []);
          onSuccess?.(nextState);
          const trackedAutoRead = autoReadAgentMessages.get(requestKey);
          const supersededByAutoRead = Boolean(trackedAutoRead && trackedAutoRead.messageId !== boundary);
          if (scopeIsCurrent() && conversations[agentId] === conversationAtStart && !supersededByAutoRead) {
            applyConversationReadState(agentId, nextState);
            if (nextState.unreadCount === 0) clearRecentReply(agentId);
          }
          const latestMessageId = latestVisibleAgentMessageId(conversations[agentId]?.messages);
          if (
            conversationReadOperations.get(requestKey) === operation &&
            scopeIsCurrent() &&
            isAgentChatReadable(agentId) &&
            latestMessageId &&
            latestMessageId !== boundary &&
            latestMessageId !== visibleMessageIdAtStart
          ) {
            queueMicrotask(() => {
              flushConversationDeltas();
              const latestVisibleMessageId = latestVisibleAgentMessageId(conversations[agentId]?.messages);
              if (
                scopeIsCurrent() &&
                isAgentChatReadable(agentId) &&
                latestVisibleMessageId &&
                latestVisibleMessageId !== boundary &&
                latestVisibleMessageId !== visibleMessageIdAtStart
              ) {
                void markAgentMessagesRead(agentId, latestVisibleMessageId, serverId).catch((error) =>
                  reportAutomaticReadFailure(agentId, error, serverId),
                );
              }
            });
          }
        });
      conversationReadOperations.set(requestKey, operation);
      try {
        await operation;
      } finally {
        if (conversationReadOperations.get(requestKey) === operation) conversationReadOperations.delete(requestKey);
      }
    }

    function holdReadState(agentId: string, serverId: string, optimistic: ConversationReadState): () => void {
      if (!scopeIsCurrent() || serverId !== activeServerId()) return () => undefined;
      let restore: ConversationReadState | undefined;
      updateConversation(agentId, (conversation) => {
        restore = conversation.read ? { ...conversation.read } : undefined;
        conversation.read = optimistic;
      });
      return () => {
        if (!scopeIsCurrent() || serverId !== activeServerId()) return;
        updateConversation(agentId, (conversation) => {
          if (sameReadState(conversation.read, optimistic)) conversation.read = restore;
        });
      };
    }

    function loadedLatestMessages(agentId: string): AgentMessage[] | undefined {
      flushConversationDeltas();
      const conversation = conversations[agentId];
      if (!conversation || conversation.loading || conversation.windowMode === "around") return undefined;
      const messages = conversation.messages.filter(
        (message) =>
          !message.streaming &&
          !message.id.startsWith("thinking:") &&
          !message.id.startsWith("ui-") &&
          !message.id.startsWith("pending:"),
      );
      return messages.length > 0 ? messages : undefined;
    }

    async function markAgentMessagesUnread(
      agentId: string,
      fromMessageId: string,
      serverId = activeServerId(),
    ): Promise<void> {
      await markUnreadFromMessage(agentId, fromMessageId, serverId);
    }

    async function markUnreadFromMessage(agentId: string, fromMessageId: string, serverId: string): Promise<boolean> {
      flushConversationDeltas();
      const requestKey = agentConversationKey(serverId, agentId);
      heldUnreadAgentChats.add(requestKey);
      const conversation = conversations[agentId];
      const rollback = holdReadState(
        agentId,
        serverId,
        markedUnreadState(conversation?.messages ?? [], fromMessageId, isIncomingAgentMessage, conversation?.read),
      );
      const operation: Promise<void> = (conversationReadOperations.get(requestKey) ?? Promise.resolve())
        .catch(() => undefined)
        .then(async () => {
          const state = await conversationPort().agent.markConversationUnread({ agentId, fromMessageId }, serverId);
          autoReadAgentMessages.delete(requestKey);
          if (scopeIsCurrent()) applyConversationReadState(agentId, state);
        });
      conversationReadOperations.set(requestKey, operation);
      try {
        await operation;
        return true;
      } catch (error) {
        heldUnreadAgentChats.delete(requestKey);
        rollback();
        appendUiError(agentId, error, currentText().t("chat.errorStatus.readState"), serverId);
        return false;
      } finally {
        if (conversationReadOperations.get(requestKey) === operation) conversationReadOperations.delete(requestKey);
      }
    }

    const unsubscribePinCache = onScopedAgentEvent(conversationPort().agent, (scoped) => {
      if (scoped.serverId === activeServerId() && scoped.event.type === "message-pins-changed") {
        cachedPinnedMessages.delete(scoped.event.agentId);
      }
    });

    const messagePins = createMemo<ConversationMessagePins>(() => {
      const serverId = activeServerId();
      return {
        list: (agentId) => {
          const server = untrack(activeServer);
          if (server?.kind === "local") {
            const cached = cachedPinnedMessages.get(agentId);
            if (cached) return Promise.resolve(cached);
          }
          return conversationPort()
            .agent.listPinnedMessages(agentId, serverId)
            .then((snapshot) => {
              if (scopeIsCurrent() && untrack(activeServer)?.kind === "local" && untrack(activeServerId) === serverId) {
                cachedPinnedMessages.set(agentId, snapshot);
              }
              return snapshot;
            });
        },
        set: (input) =>
          conversationPort()
            .agent.setMessagePinned(input, serverId)
            .then((snapshot) => {
              if (scopeIsCurrent() && untrack(activeServer)?.kind === "local" && untrack(activeServerId) === serverId) {
                cachedPinnedMessages.set(snapshot.agentId, snapshot);
              }
              return snapshot;
            }),
        subscribe: (agentId, changed) =>
          onScopedAgentEvent(conversationPort().agent, (scoped) => {
            if (
              scoped.serverId === serverId &&
              scoped.event.type === "message-pins-changed" &&
              scoped.event.agentId === agentId
            ) {
              cachedPinnedMessages.delete(agentId);
              changed();
            }
          }),
      };
    });

    async function deleteAgentMessage(
      agentId: string,
      messageId: string,
      taskId?: string,
      serverId = activeServerId(),
    ): Promise<void> {
      await conversationPort().agent.deleteConversationMessage(
        taskId === undefined ? { agentId, messageId } : { agentId, messageId, taskId },
        serverId,
      );
      if (taskId !== undefined || !scopeIsCurrent() || !conversations[agentId]) return;
      flushConversationDeltas();
      rawAgentMessageBodies.delete(agentMessageKey(agentId, messageId));
      updateConversation(agentId, (conversation) => {
        conversation.messages = conversation.messages.filter((message) => message.id !== messageId);
        conversation.references = Object.fromEntries(
          Object.entries(conversation.references ?? {}).filter(([id]) => id !== messageId),
        );
        conversation.missingReferences = { ...conversation.missingReferences, [messageId]: true };
      });
    }

    async function markAgentChatRead(agentId: string, serverId = activeServerId()): Promise<void> {
      const reportFailure = (error: unknown) =>
        appendUiError(agentId, error, currentText().t("chat.errorStatus.readState"), serverId);
      const readOwnChat = async () => {
        const loadedMessageId = serverId === activeServerId() ? loadedLatestMessages(agentId)?.at(-1)?.id : undefined;
        const rollback = holdReadState(
          agentId,
          serverId,
          markedReadState(loadedMessageId ?? conversations[agentId]?.read?.throughMessageId ?? null),
        );
        try {
          const latestMessageId =
            loadedMessageId ??
            (
              await conversationPort().agent.readConversationPage(
                { agentId, anchor: { type: "latest" }, limit: 1 },
                serverId,
              )
            ).messages.at(-1)?.id;
          if (latestMessageId) await markAgentMessagesRead(agentId, latestMessageId, serverId);
          else rollback();
        } catch (error) {
          rollback();
          throw error;
        }
      };
      await Promise.all([
        (unreadReplies()[agentId] ?? 0) > 0 ? readOwnChat().catch(reportFailure) : undefined,
        (agentTasks.unreadTotals()[agentId] ?? 0) > 0
          ? agentTasks.markAllTasksRead(agentId).catch(reportFailure)
          : undefined,
      ]);
    }

    async function markAllAgentMessagesRead(): Promise<void> {
      const serverId = activeServerId();
      await Promise.all(agentList().map((agent) => markAgentChatRead(agent.id, serverId)));
    }

    async function markAgentChatUnread(agentId: string, serverId = activeServerId()): Promise<void> {
      const loaded = serverId === activeServerId() ? loadedLatestMessages(agentId) : undefined;
      const loadedReply = loaded?.findLast(isIncomingAgentMessage);
      if (loadedReply) {
        await markUnreadFromMessage(agentId, loadedReply.id, serverId);
        return;
      }
      const rollback = holdReadState(agentId, serverId, heldUnreadState(conversations[agentId]?.read));
      try {
        const page = await conversationPort().agent.readConversationPage(
          { agentId, anchor: { type: "latest" }, limit: LATEST_PAGE_SIZE },
          serverId,
        );
        const latestReply = latestIncomingConversationMessage(page.messages);
        if (!latestReply || !(await markUnreadFromMessage(agentId, latestReply.id, serverId))) rollback();
      } catch (error) {
        rollback();
        appendUiError(agentId, error, currentText().t("chat.errorStatus.readState"), serverId);
      }
    }

    function presentPromptResolution(agentId: string, turnId: string, requestId: string | number): void {
      const requestKey = promptRequestKey(turnId, requestId);
      if (!requestKey) return;
      const promptKey = ownChatAttentionKey(agentId);
      const currentPrompt = pendingPrompts()[promptKey];
      if (
        currentPrompt?.type !== "prompt" ||
        promptRequestKey(currentPrompt.turnId, currentPrompt.requestId) !== requestKey
      ) {
        return;
      }
      flushConversationDeltas();
      const persisted = (conversations[agentId]?.messages ?? []).some(
        (message) => messagePromptRequestKey(message) === requestKey && message.questionPrompt?.resolution !== null,
      );
      if (persisted) {
        setPendingPrompts((current) => ({ ...current, [promptKey]: undefined }));
        setPresentedPromptResolutions((current) => ({ ...current, [agentId]: undefined }));
        setSubmittedPromptRequests((current) => ({ ...current, [agentId]: undefined }));
        return;
      }
      setPresentedPromptResolutions((current) => ({ ...current, [agentId]: requestKey }));
    }

    document.addEventListener("visibilitychange", applyPendingConversations);
    document.addEventListener("visibilitychange", refreshOpenRemoteChatWhenVisible);
    onCleanup(() => {
      document.removeEventListener("visibilitychange", applyPendingConversations);
      unsubscribePinCache();
      document.removeEventListener("visibilitychange", refreshOpenRemoteChatWhenVisible);
      cancelConversationFrame?.();
      cancelDeltaFrame?.();
      cancelRuntimeReplyFrame?.();
    });

    return {
      conversations,
      retryConversation: () => setForcedRefreshRevision((current) => current + 1),
      prefetchAgentConversation,
      invalidateConversation,
      noteQueueChanged,
      unreadReplies,
      agentUnreadReplies,
      recentReplies,
      activeMessages,
      agentChatsToRetryRead,
      initializeConversation,
      removeConversation,
      applyRuntimeMessages,
      readMissingSentMessages,
      requestConversationRead,
      clearRecentReplies,
      applyConversationReads,
      scheduleConversation,
      isAgentChatOpen,
      isAgentChatReadable,
      autoMarkAgentMessageRead,
      applyConversationDelta,
      flushConversationDeltas,
      applyConversationPage,
      loadOlderAgentMessages,
      loadLatestAgentMessages,
      releaseOlderAgentMessages,
      loadAgentMessagePage,
      pruneInactiveAgentHistory,
      markReplyCompleted,
      clearRecentReply,
      searchAgentMessages,
      searchAgentThreadMessages,
      sendMessage,
      markAgentMessagesRead,
      markAgentMessagesUnread,
      deleteAgentMessage,
      messagePins,
      markAgentChatRead,
      markAgentChatUnread,
      markAllAgentMessagesRead,
      presentPromptResolution,
      setTeamTyping: chatWindow ? () => undefined : notifyTeamTyping,
    };
  },
});

export const ConversationProvider = Conversation.provider;
export const useConversation = Conversation.use;
