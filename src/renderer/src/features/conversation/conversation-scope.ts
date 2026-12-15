import { agentHearsAudio, isKnownAgentProvider, providerDisplayName } from "@openbot/contracts/agent-providers";
import {
  type FileQuoteTarget,
  fileQuoteId,
  fileQuoteTarget,
  limitedQuoteText,
  serializeChatTagReference,
} from "@openbot/contracts/chat-tag-references";
import { isProgressBubbleItemId } from "@openbot/contracts/conversation-narration";
import {
  type AgentModelChoice,
  AUTOMATIC_VOICE_LANGUAGE,
  customProviderOfModel,
  isCustomProviderHarness,
  type McpSignInRelayPage,
  type RetryTurnInput,
  relayableSignInLink,
  type UpdateAgentInput,
} from "@openbot/contracts/ipc";
import { AGENT_FAST_MODE_CAPABILITY } from "@openbot/contracts/team-protocol/agent-fast-mode-v1";
import { AGENT_SPEED_CAPABILITY } from "@openbot/contracts/team-protocol/agent-speed-v1";
import { dialogShown, toast } from "@openbot/ui";
import type { QuestionPromptComposerAnswer } from "@openbot/ui/components/QuestionPromptBubble";
import type { AgentMessage } from "@openbot/ui/data";
import { awaitingReplyEnded } from "@openbot/ui/features/conversation/AwaitingReplies";
import type { QuoteRequest } from "@openbot/ui/features/conversation/ComposerEditor";
import { calculateChatScrollMargin } from "@openbot/ui/features/conversation/createChatVirtualizer";
import type { AgentThreadVoice } from "@openbot/ui/features/conversation/threads/AgentThreadView";
import { MAIN_THREAD_ID } from "@openbot/ui/features/conversation/threads/thread-types";
import { settleStartup } from "@openbot/ui/startup-settled";
import { currentText } from "@openbot/ui/text";
import { usesTouchLayout } from "@openbot/ui/utils";
import { appendVoiceTranscript } from "@openbot/ui/voice-recording";
import { errorReference } from "@openbot/user-errors";
import type { VirtualItem } from "@tanstack/virtual-core";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  flush,
  onCleanup,
  onSettled,
  untrack,
  useContext,
} from "solid-js";
import { actionToast } from "../../action-toast";
import { matchesShortcut } from "../../keyboard-shortcut-preference";
import { holdNativeBrowserPage, reserveNativeBrowserPageInset } from "../../native-browser-page";
import { createScopeGuard } from "../../scope-lifetime";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { codexLiveAccess } from "../speech/codex-live-access";
import { followDictatedChannelReply } from "../speech/speech-replies";
import { insideOverlay } from "../window/workspace-shortcuts";
import { createAnswerStartPlacement } from "./answer-start-placement";
import { createAttachmentImportSounds } from "./attachment-import-sounds";
import { createChangeMarkerActions } from "./change-marker-actions";
import { createBottomDropTracker, createBottomSlide, createRewrapFrames } from "./chat-bottom-slide";
import { onlyLastMessageChanged } from "./chat-follow-inputs";
import { chatOpeningLook } from "./chat-opening-look";
import { captureScrollAnchor, followAnchorScroll, type ScrollAnchor, scrollAnchorShift } from "./chat-scroll-anchor";
import { type ChatScrollNote, chatScrollState, noteChatScroll } from "./chat-scroll-log";
import {
  type ChatReadingPosition,
  chatScrollMemory,
  chatScrollMemoryKey,
  readingPositionAt,
  readingPositionPlace,
  readingPositionRow,
} from "./chat-scroll-memory";
import type { ChatSearchMatch } from "./chat-search";
import { appendDraftText, EMPTY_DRAFT } from "./composer-draft";
import { useConversationController } from "./conversation-controller-context";
import { agentConversationKey, composerDraftKey, promptRequestKey } from "./conversation-keys";
import { conversationPort } from "./conversation-port";
import { conversationRuntime } from "./conversation-runtime";
import type {
  AgentSettingsRequest,
  ComposerDraft,
  ConversationProps,
  ConversationTarget,
  RightPanelMode,
  SidePanelPane,
} from "./conversation-types";
import {
  clearQuotedTextHighlight,
  highlightQuotedText,
  messageTextBlocks,
  revealFileQuote,
  stopRevealingFileQuote,
  workspaceAgentOfPath,
} from "./quoted-text";
import { createReaderScrollIntent } from "./reader-scroll-intent";
import { watchReaderMediaPlay } from "./reader-video-play";
import type { SkillSuggestionSaveResult } from "./SkillSuggestionChatCard";
import { createSideDock } from "./side-dock";
import { createActivityStore } from "./stores/activity-store";
import { createBrowserStore } from "./stores/browser-store";
import { createComposerActions } from "./stores/composer-actions";
import { conversationOwnerId, createComposerStore, currentConversationTarget } from "./stores/composer-store";
import { createMcpServersStore } from "./stores/mcp-servers-store";
import { createMessageActions, draftWithPageContext, draftWithPageText } from "./stores/message-actions";
import { createMessagePinsStore } from "./stores/message-pins-store";
import { createPanelsStore, isSidePanelMode } from "./stores/panels-store";
import {
  PENDING_SEND_ID_PREFIX,
  type PendingSend,
  pendingSendHoldsQueue,
  pendingSendMessage,
} from "./stores/pending-send-store";
import { createQueueStore } from "./stores/queue-store";
import { createReplyJumpStore } from "./stores/reply-jump-store";
import { createScrollStore } from "./stores/scroll-store";
import { createSearchStore } from "./stores/search-store";
import { createSettingsStore, runtimeSettingsEqual } from "./stores/settings-store";
import { createSideQuestionStore } from "./stores/side-question-store";
import { createSkillsStore } from "./stores/skills-store";
import { createThreadComposerActions } from "./stores/thread-composer-actions";
import { createThreadQueue } from "./stores/thread-queue-edit";
import { createVideoCommentActions } from "./stores/video-comment-actions";
import { createVoiceConversation } from "./stores/voice-conversation-store";
import { createVoiceStore } from "./stores/voice-store";
import { claimVoiceLanguageNotice } from "./voice-language-notice";
import { voiceStopNoticeText } from "./voice-status";

const handledSettingsRequests = new WeakSet<AgentSettingsRequest>();

const handledMessageFocusRequests = new WeakSet<NonNullable<ConversationProps["messageFocusRequest"]>>();
const MESSAGE_FOCUS_ROW_FRAMES = 4;

function builtInBrowserPage(url: string): boolean {
  const page = URL.parse(url);
  return (page?.protocol === "http:" || page?.protocol === "https:") && relayableSignInLink(url) === null;
}

function isSentCopy(message: AgentMessage, send: PendingSend): boolean {
  const names = (message.attachments ?? []).map((attachment) => attachment.name);
  return (
    message.body.trim() === send.text.trim() &&
    (message.replyToMessageId ?? null) === send.draft.replyToMessageId &&
    names.length === send.draft.attachments.length &&
    send.draft.attachments.every((attachment, index) => attachment.name === names[index])
  );
}

function onlySentCopy(rows: readonly AgentMessage[], send: PendingSend): AgentMessage | undefined {
  const copies = rows.filter((message) => isSentCopy(message, send));
  return copies.length === 1 ? copies[0] : undefined;
}

function newAnswerAtEnd(
  rows: readonly AgentMessage[],
  drawnBefore: ReadonlyMap<VirtualItem["key"], number>,
  rowKey: (message: AgentMessage) => string,
): AgentMessage | undefined {
  let answer: AgentMessage | undefined;
  for (let index = rows.length - 1; index >= Math.max(0, rows.length - NEW_ROWS_LIMIT); index -= 1) {
    const row = rows[index];
    if (!row) return undefined;
    if (drawnBefore.has(row.id) || drawnBefore.has(rowKey(row))) return answer;
    if (row.author === "agent" && row.kind === "text" && row.itemType !== "commentary") answer = row;
  }
  return undefined;
}

function answerStartOffset(element: HTMLDivElement, messageId: string, slideOffset = 0): number | undefined {
  const marker = element.querySelector<HTMLElement>(`[data-chat-search-message="${CSS.escape(messageId)}"]`);
  const row = marker?.closest<HTMLElement>(".virtual-chat-row") ?? marker;
  if (!row) return undefined;
  // A bottom slide draws the rows shifted (chat-bottom-slide.ts); the layout place is without it.
  const top = row.getBoundingClientRect().top - slideOffset - element.getBoundingClientRect().top + element.scrollTop;
  return Math.max(0, top - ANSWER_START_GAP_PX);
}

const SENT_MESSAGE_PIN_MS = 400;
/** Fork (docs/fork/FEATURES.md #144): how long an opening chat may stay hidden while its rows settle. */
const OPENING_STILL_FRAMES = 1;
const OPENING_HOLD_MS = 500;
const OPENING_LOAD_HOLD_MS = 1_200;
/** Fork (docs/fork/FEATURES.md #165): older pages an opening chat may load to find where the reader stopped. */
const READING_POSITION_OLDER_PAGES = 6;
/** Fork (docs/fork/FEATURES.md #165): how long a chat that opens where the reader stopped may stay hidden. */
const READING_POSITION_HOLD_MS = 1_000;
/** Fork (docs/fork/FEATURES.md #165): how long after it shows the remembered row keeps its place by itself. */
const READING_POSITION_SETTLE_MS = 4_000;
/** Fork (docs/fork/FEATURES.md #165): how long an opening working chat may wait for its queue and waits. */
const OPENING_EXTRAS_HOLD_MS = 250;
/** Within this distance of the end the chat counts as at the latest message. */
const LATEST_MARGIN_PX = 80;
const SENT_MESSAGE_CHECK_DELAYS_MS = [3_000, 10_000] as const;
const NEW_ROWS_LIMIT = 8;
const ANSWER_START_GAP_PX = 16;
const WAITING_QUESTION_CARD = '.question-prompt-bubble:not([data-state="done"])';

interface PreviewThreadTarget {
  draftKey: string;
  panelThreadId?: string;
}

export function createConversationViewScope(props: ConversationProps) {
  const controller = useConversationController();
  const channel = untrack(() => props.channel);
  const agentReady = () => props.agentStatus.phase === "ready";
  const sideThreadOpen = () => props.threads?.open !== undefined;
  const providerUpdateRequired = () =>
    props.agentStatus.providers?.find(
      (provider) => provider.id === props.agent?.provider && provider.state === "outdated",
    );
  const {
    drafts: agentDrafts,
    setDrafts: setAgentDrafts,
    channelDrafts,
    setChannelDrafts,
    editingAgentId,
    setEditingAgentId,
    editingServerId,
    setEditingServerId,
    editingDeliveryId,
    setEditingDeliveryId,
    editingEditId,
    setEditingEditId,
    editingDraftBackup,
    setEditingDraftBackup,
    editingOriginalAttachmentIds,
    setEditingOriginalAttachmentIds,
    editingPendingSave,
    setEditingPendingSave,
    persistDrafts,
    composerFocusRequest,
    setComposerFocusRequest,
    pendingSends,
    attachmentUploads,
    showComposerActions,
    setShowComposerActions,
    importingDrafts,
    setImportingDrafts,
    pastePreviews,
    setPastePreviews,
    composerErrors,
    setComposerErrors,
    composerErrorReferences,
    setComposerErrorReferences,
    conversationErrors,
    setConversationErrors,
    conversationErrorRuns,
    voicePhase,
    setVoicePhase,
    voiceModelProgress,
    setVoiceModelProgress,
    voiceElapsedSeconds,
    setVoiceElapsedSeconds,
    voiceLiveTranscript,
    setVoiceLiveTranscript,
    voiceThreadKey,
    setVoiceThreadKey,
    voiceLevels,
    setVoiceLevels,
    voiceStopNotice,
    setVoiceStopNotice,
    voiceLanguageChoice,
    setVoiceLanguageChoice,
    markingRead,
    setMarkingRead,
    submitting,
    setSubmitting,
    dropActive,
    setDropActive,
    rightPanels,
    setRightPanels,
    settingsProvider,
    setSettingsProvider,
    settingsModel,
    setSettingsModel,
    settingsReasoning,
    setSettingsReasoning,
    browserAddress,
    setBrowserAddress,
    browserPipBounds,
    setBrowserPipBounds,
    browserWindowOpen,
    setBrowserWindowOpen,
    browserWindowBounds,
    setBrowserWindowBounds,
    sidebarFilePreview,
    setSidebarFilePreview,
    openReactionMessageId,
    setOpenReactionMessageId,
    expandedEmojiMessageId,
    setExpandedEmojiMessageId,
    copiedMessageId,
    setCopiedMessageId,
    chatSearchOpen,
    setChatSearchOpen,
    chatSearchQuery,
    setChatSearchQuery,
    chatSearchMatches,
    setChatSearchMatches,
    activeChatSearchIndex,
    setActiveChatSearchIndex,
    chatSearchMessageIds,
    setChatSearchMessageIds,
    chatSearchTotal,
    setChatSearchTotal,
    sidePanelWidth,
    setSidePanelWidth,
    hiddenAwaitingReplyIds,
    setHiddenAwaitingReplyIds,
    sideQuestions: sideQuestionStates,
    setSideQuestions,
    sidePanels,
    setSidePanels,
    sidePanelShown,
    setSidePanelShown,
    resources,
  } = controller;
  const drafts = channel ? channelDrafts : agentDrafts;
  const setDrafts = channel ? setChannelDrafts : setAgentDrafts;
  const setScopedComposerError = (error: string | null, targetOverride?: ConversationTarget, cause?: unknown): void => {
    const target = targetOverride ?? currentConversationTarget(props);
    if (!target) return;
    const key = composerDraftKey(target);
    const reference = error === null || cause === undefined ? null : errorReference(cause);
    setComposerErrorReferences((current) => {
      if (reference && error) return { ...current, [key]: { message: error, reference } };
      if (!(key in current)) return current;
      const { [key]: _removed, ...next } = current;
      return next;
    });
    if (error === null) {
      setComposerErrors((current) => {
        if (!(key in current)) return current;
        const { [key]: _removed, ...next } = current;
        return next;
      });
      return;
    }
    setComposerErrors((current) => (current[key] === error ? current : { ...current, [key]: error }));
  };
  const panels = createPanelsStore({
    props,
    rightPanels,
    setRightPanels,
    panels: sidePanels,
    setPanels: setSidePanels,
    settingsProvider,
    settingsModel,
    settingsReasoning,
    setBrowserPipBounds,
    browserWindowOpen,
    setBrowserWindowOpen,
    setBrowserWindowBounds,
    sidebarFilePreview,
    setSidebarFilePreview,
    setComposerError: setScopedComposerError,
    nextFilePreviewGeneration: () => {
      resources.filePreviewRequestGeneration += 1;
      return resources.filePreviewRequestGeneration;
    },
    currentFilePreviewGeneration: () => resources.filePreviewRequestGeneration,
    invalidateFilePreviewGeneration: () => {
      resources.filePreviewRequestGeneration += 1;
    },
  });
  const {
    skillSettingsRequest,
    openSkillSettings,
    clearSkillSettingsRequest,
    instructionsSettingsRequest,
    openInstructionsSettings,
    agentSettingRowRequest,
    openAgentSettingRow,
    handleAgentSettingRowRequest,
    routineSettingsRequest,
    activeRightPanel,
    settingsOpen,
    filesOpen,
    sideSplits,
    paneSplit,
    paneShown,
    removeSplitPane,
    moveSidePanelPane,
    panelSubagentId,
    openSubagentPanel,
    panelThreadId,
    openPanelThread,
    sidePanel,
    sidePanelOpen,
    setSidePanelMaximized,
    removeSidePanelPane,
    removeSidePanelFile,
    moveSidePanelFile,
    openSidePanelFile,
    filePreviewOpen,
    setActiveRightPanel,
    openRoutineSettings,
    handleRoutineSettingsRequest,
    clearRoutineSettingsRequest,
    openRoutineRunMessage,
    showBrowserPip,
    saveBrowserPipBounds,
    saveBrowserWindowBounds,
    openBrowserWindow,
    reattachBrowserWindow,
    hideBrowserPanel,
    openFileFromThread,
    previewAttachment,
    openAttachedCopy,
    attachmentAction,
    attachmentDownloads,
    imageCopies,
    openSharedFile,
    openThreadFile,
    openWorkspaceFile,
    openWorkspaceFolder,
    openWorkspaceFolderEntry,
    openPreviewPageFile,
    previewQuoteId,
    previewFileKey,
    reloadSidebarFile,
    previewWorkspaceAgentId,
    sidebarFileBack,
    openSidebarFileBack,
    openSidebarFileExternally,
    downloadSidebarFile,
    downloadMessageImageFile,
    revealSidebarFile,
    clearSidebarFilePreview,
  } = panels;
  // Fork (docs/fork/FEATURES.md, "Side panel and shell motion"): the docked panel's slide state.
  const sideDock = createSideDock(
    sidePanelOpen,
    () => conversationOwnerId(props),
    () => conversationPanelElement(),
  );
  const changeMarkerActions = createChangeMarkerActions(props, Boolean(channel), {
    skill: openSkillSettings,
    instructions: openInstructionsSettings,
  });
  const sideQuestions = createSideQuestionStore({
    props,
    questions: sideQuestionStates,
    setQuestions: setSideQuestions,
    openPane: () => setActiveRightPanel("question"),
  });
  const {
    sideQuestionAvailable,
    sideQuestion,
    setSideQuestionDraft,
    openSideQuestion,
    askSideQuestion,
    deleteSideQuestion,
  } = sideQuestions;
  async function saveSkillSuggestion(messageId: string, reply: string): Promise<SkillSuggestionSaveResult> {
    const target = currentTarget();
    const agentId = props.agent?.id;
    if (agentId) {
      const input = { agentId, messageId };
      const save = props.runtime
        ? props.runtime.saveSkillSuggestion?.(input)
        : conversationPort().agent.saveSkillSuggestion(input, props.server?.id);
      const result = await save?.catch(() => null);
      if (result?.saved === true) return "saved";
    }
    return sendCardReplyNow(reply, target) ? "sent" : null;
  }
  const skills = createSkillsStore({ props, settingsOpen });
  const { installedSkills, installedSkillsLoadFailed } = skills;
  const { mcpServers } = createMcpServersStore({ props });
  const composer = createComposerStore({
    props,
    drafts,
    setDrafts,
    conversationErrors,
    setConversationErrors,
    composerErrors,
    setComposerErrors,
    editingAgentId,
    editingServerId,
    editingDeliveryId,
    editingPendingSave,
    pastePreviews,
    seenMessageIds: resources.seenMessageIds,
  });
  const {
    currentTarget,
    currentEditingDeliveryId,
    currentDraft,
    currentConversationError,
    currentComposerError,
    currentChatError,
    unreferencedDraftAttachments,
    rowDraftAttachments,
    currentPastePreviews,
    composerHasContent,
    replyTarget,
    markMessageSeen,
    updateCurrentDraft,
    clearSubmittedDraft,
    clearConversationError,
    setConversationError,
    clearComposerError,
    setComposerErrorForTarget,
    clearChatErrors,
  } = composer;
  const currentChatErrorReference = createMemo(() => {
    const target = currentTarget();
    const message = currentComposerError();
    if (!target || !message) return null;
    const entry = composerErrorReferences()[composerDraftKey(target)];
    return entry?.message === message ? entry.reference : null;
  });
  const currentChatErrorEntry = createMemo(() => {
    const target = currentTarget();
    const message = currentChatError();
    if (!target || !message) return null;
    const entry = conversationErrorRuns()[composerDraftKey(target)];
    return entry?.message === message ? entry : null;
  });
  const currentChatErrorRun = () => currentChatErrorEntry()?.run ?? null;
  const currentChatErrorLink = () => currentChatErrorEntry()?.link ?? null;
  const currentChatErrorDetails = () => currentChatErrorEntry()?.details ?? null;
  const currentChatErrorNotice = () => currentChatErrorEntry()?.notice === true;
  const retryTurnCall = (): ((input: RetryTurnInput) => Promise<void>) | undefined => {
    if (props.runtime) return props.runtime.retryTurn;
    const serverId = props.server?.id;
    return (input) => conversationPort().agent.retryTurn(input, serverId);
  };
  const currentChatErrorRetry = () => (retryTurnCall() ? (currentChatErrorEntry()?.retry ?? null) : null);
  const currentRetryModels = () =>
    props.retriesOnOtherModel === true ? (currentChatErrorRetry()?.offer.models ?? []) : [];
  const [retriedTurn, setRetriedTurn] = createSignal<{ key: string; model: AgentModelChoice | null } | null>(null);
  const currentRetriedTurn = createMemo(() => {
    const retried = retriedTurn();
    const target = currentTarget();
    return retried && target && retried.key === composerDraftKey(target) ? retried : null;
  });
  const [retryingTurn, setRetryingTurn] = createSignal(false);
  async function retryCurrentTurn(model?: AgentModelChoice): Promise<void> {
    const target = currentTarget();
    const agentId = props.agent?.id;
    const retry = currentChatErrorRetry();
    const call = retryTurnCall();
    if (!target || !agentId || !retry || !call || retryingTurn()) return;
    setRetryingTurn(true);
    try {
      await call({ agentId, turnId: retry.offer.turnId, ...(model ? { model } : {}) });
      clearChatErrors(target);
      setRetriedTurn({ key: composerDraftKey(target), model: model ?? null });
    } catch (error) {
      const { t, errorMessage } = currentText();
      toast.error(errorMessage(error, t("chat.retry.failed")));
    } finally {
      setRetryingTurn(false);
    }
  }
  const dismissRetriedTurn = () => setRetriedTurn(null);
  let retriedTurnRunning = false;
  createEffect(
    () => (retriedTurn() ? Boolean(props.activeTurnId) : null),
    (running) => {
      if (running === null) {
        retriedTurnRunning = false;
        return;
      }
      if (running) retriedTurnRunning = true;
      else if (retriedTurnRunning) {
        retriedTurnRunning = false;
        setRetriedTurn(null);
      }
    },
  );
  const attachmentBusy = (target = currentTarget()) =>
    target !== undefined && importingDrafts().has(composerDraftKey(target));
  const uploadFailed = (target = currentTarget()) =>
    target !== undefined && attachmentUploads.hasFailed(composerDraftKey(target));
  const syncAttachmentImports = () =>
    setImportingDrafts(new Set(Array.from(resources.importTargetAgents.values(), composerDraftKey)));
  const currentUploads = createMemo(() => {
    const target = currentTarget();
    return target ? attachmentUploads.list(composerDraftKey(target)) : [];
  });
  const removeUpload = (requestId: string) => {
    attachmentUploads.remove(requestId);
    resources.importTargetAgents.delete(requestId);
    syncAttachmentImports();
    conversationRuntime(props).agent.discardAttachmentImport?.(requestId);
  };
  const retryUpload = (requestId: string) => conversationRuntime(props).agent.retryAttachmentImport?.(requestId);
  const currentPendingSends = createMemo(() => pendingSends.list(currentTarget()));
  const startingDeliveryIds = createMemo(() => {
    const ids = new Set<string>();
    const unanswered: string[] = [];
    const deliveries = new Map((props.queue?.deliveries ?? []).map((delivery) => [delivery.id, delivery]));
    for (const send of currentPendingSends()) {
      if (send.messageId && !send.queued) {
        // Fork (docs/fork/FEATURES.md #132): the sent bubble stays while the host starts or steers its
        // message, however long the provider takes, and gives way to the panel as soon as the host
        // says why the message waits (a routine run, a provider that cannot steer, a refused steer).
        const delivery = deliveries.get(send.messageId);
        if (delivery?.status === "queued" && delivery.steerFallback) continue;
        if (send.starting || send.sentDuringWelcome || delivery?.status === "starting") ids.add(send.messageId);
      } else if (send.state === "sending" && !send.queued) unanswered.push(send.text.trim());
    }
    if (unanswered.length === 0) return ids;
    for (const delivery of [...(props.queue?.deliveries ?? [])].reverse()) {
      const waiting = delivery.status === "queued" || delivery.status === "starting";
      if (!waiting || delivery.sender.kind !== "user" || ids.has(delivery.id)) continue;
      const index = unanswered.indexOf(delivery.text.trim());
      if (index < 0) continue;
      ids.add(delivery.id);
      unanswered.splice(index, 1);
    }
    return ids;
  });
  // Fork (docs/fork/FEATURES.md #132): the host delivery of each queued send still in flight, matched by
  // text among the deliveries that appeared since it was sent, so its panel row hands over in place.
  const deliveriesBefore = new Map<string, ReadonlySet<string>>();
  const queuedSendDeliveryIds = createMemo((): ReadonlyMap<string, string> => {
    const found = new Map<string, string>();
    const waiting = currentPendingSends().filter((send) => send.queued && send.state === "sending");
    for (const id of deliveriesBefore.keys())
      if (!waiting.some((send) => send.clientMessageId === id)) deliveriesBefore.delete(id);
    if (waiting.length === 0) return found;
    const deliveries = (props.queue?.deliveries ?? []).filter((delivery) => delivery.sender.kind === "user");
    const taken = new Set<string>();
    for (const send of waiting) {
      const before = deliveriesBefore.get(send.clientMessageId);
      if (!before) {
        deliveriesBefore.set(send.clientMessageId, new Set(deliveries.map((delivery) => delivery.id)));
        continue;
      }
      const match = deliveries.find(
        (delivery) => !before.has(delivery.id) && !taken.has(delivery.id) && delivery.text.trim() === send.text.trim(),
      );
      if (!match) continue;
      found.set(send.clientMessageId, match.id);
      taken.add(match.id);
    }
    return found;
  });
  const queue = createQueueStore({
    props,
    hiddenAwaitingReplyIds,
    startingDeliveryIds,
    pendingSends: currentPendingSends,
    queuedSendDeliveryIds,
  });
  const {
    activeDeliveries,
    orderedQueuedDeliveries,
    presentedQueueDeliveries,
    panelDeliveries,
    sendingQueueIds,
    queueHandoffs,
    queuePanelVisible,
    queueOpen,
    renderedQueueDeliveries,
  } = queue;
  const awaitingReplies = channel
    ? createMemo(() => {
        const hidden = hiddenAwaitingReplyIds();
        return channel.awaitingReplies().filter((row) => !(hidden.has(row.id) && awaitingReplyEnded(row.state)));
      })
    : queue.awaitingReplies;
  const dismissAwaitingReplies = () => {
    setHiddenAwaitingReplyIds((ids) => new Set([...ids, ...awaitingReplies().map((row) => row.id)]));
    setComposerFocusRequest((value) => value + 1);
  };
  const stopAwaitingReply = (rowId: string) => {
    const row = awaitingReplies().find((item) => item.id === rowId);
    if (row?.agent && row.deliveryId) props.onCancelQueuedMessage(row.deliveryId, row.agent.id);
  };
  const activity = createActivityStore({
    props,
    activeDeliveries,
    shownMessages: () => scroll.shownMessages(),
    agentActivityLabels: resources.agentActivityLabels,
    turnRuntimes: resources.turnRuntimes,
  });
  const {
    renderedAgentActivity,
    activeStepActivity,
    thinkingAfterStep,
    activeTurnOutputShown,
    agentActivitySpaceReserved,
    setAgentActivitySpaceReserved,
    agentActivity,
    runningTurnRuntime,
    providerSilentMinutes,
    providerOffline,
  } = activity;
  createEffect(
    () =>
      !channel && currentPendingSends().length > 0
        ? agentConversationKey(props.server?.id ?? "local", props.agent?.id ?? "")
        : undefined,
    (sendingChat) => {
      if (sendingChat) setAgentActivitySpaceReserved(true);
    },
  );
  const agentProviderName = () => {
    const agent = props.agent;
    if (!agent) return undefined;
    const endpoint = isCustomProviderHarness(agent.provider)
      ? customProviderOfModel(agent.model, props.customProviders ?? [])
      : undefined;
    return endpoint?.name ?? providerDisplayName(agent.provider);
  };
  const browser = createBrowserStore({
    props,
    browserOpenRequests: resources.browserOpenRequests,
    browserAddress,
    setBrowserAddress,
    setComposerError: setScopedComposerError,
    browserWindowOpen,
    takeoverPageRequest: controller.browserTakeoverPageRequest,
    setTakeoverPageRequest: controller.setBrowserTakeoverPageRequest,
    panels: {
      activeRightPanel,
      paneShown,
      setActiveRightPanel,
      reattachBrowserWindow,
      closeBrowserPane,
      dropBrowserPane,
    },
  });
  const {
    browserSidebarOpen,
    browserExpandedOpen,
    browserPipOpen,
    screenOpen,
    allBrowserTabs,
    browserTabs,
    activeBrowserTab,
    browserTakeoverTab,
    browserTakeoverPreview,
    browserTakeoverResolution,
    respondToBrowserTakeover,
    openBrowserTakeoverTab,
    openWaitingAgent,
    canOpenBrowserTakeoverTab,
    browserTabNotice,
    noticeBrowserTabs,
    localSignIn,
    activeBrowserControl,
    actingBrowserControl,
    browserControlAgent,
    browserControlForTab,
    browserControllerForTab,
    openBrowserAddress,
    closeBrowserTab,
    activateBrowserTab,
    showBrowserTabOf,
    browserTabOwner,
    reloadBrowserTab,
    stopBrowserTab,
    answerBrowserPermission,
    permissionAnswerPending,
    answerBrowserHttpSignIn,
    navigateBrowserTab,
    takeBrowserControl,
    releaseBrowserControl,
    changeBrowserElementNotes,
    takeBrowserElementNotes,
    startedBrowserElementPickers,
    browserTeach,
    canTeachBrowserTask,
    openBrowserTeach,
    closeBrowserTeach,
    startBrowserTeach,
    stopBrowserTeach,
  } = browser;
  function showBrowserPanel() {
    setActiveRightPanel("browser");
    if (browserTabs().length === 0) void openBrowserAddress();
  }
  const sidePanelPaneActions: { [Pane in SidePanelPane]?: { open?: () => void; release?: () => void } } = {
    browser: { open: showBrowserPanel },
    question: { release: () => deleteSideQuestion() },
  };
  function openSidePanelPane(pane: SidePanelPane) {
    const open = sidePanelPaneActions[pane]?.open;
    if (open) open();
    else setActiveRightPanel(pane);
  }
  const sideThreadIds = () => props.threads?.side.tabs.map((thread) => thread.id) ?? [];
  const shownPanelThreadId = () => {
    const id = panelThreadId();
    return id !== null && sideThreadIds().includes(id) ? id : null;
  };
  function toggleSidePanel() {
    if (sidePanelOpen()) closeSidePanel();
    else showSidePanel();
  }
  // Fork (docs/fork/FEATURES.md, perf F7): the side dock slides the panel out, so upstream's
  // whole-page side-panel-close view transition (#16017) is not used.
  function closeSidePanel() {
    hideBrowserPanel();
  }
  function showSidePanel(startsBrowser = true) {
    const { panes, selected, files, file } = sidePanel();
    const opens = (pane: SidePanelPane | undefined): pane is SidePanelPane =>
      pane !== undefined && (startsBrowser || pane !== "browser" || browserTabs().length > 0);
    const pane = selected && panes.includes(selected) && opens(selected) ? selected : null;
    const thread = shownPanelThreadId() ?? sideThreadIds()[0];
    if (file && files.some((item) => item.key === file)) {
      setActiveRightPanel("side-panel");
      openSidePanelFile(file);
    } else if (pane) openSidePanelPane(pane);
    else if (thread && selected === null) openPanelThread(thread);
    else if (opens(panes[0])) openSidePanelPane(panes[0]);
    else setActiveRightPanel("side-panel");
  }
  function leavePanelThread(id: string, leave: () => void) {
    const shown = activeRightPanel() === "thread" && shownPanelThreadId() === id;
    const ids = sideThreadIds();
    const index = ids.indexOf(id);
    leave();
    if (!shown) return;
    const rest = ids.filter((other) => other !== id);
    const thread = rest[Math.min(Math.max(index, 0), rest.length - 1)];
    const pane = sidePanel().panes.at(-1);
    const file = sidePanel().files.at(-1);
    if (thread) openPanelThread(thread);
    else if (pane) openSidePanelPane(pane);
    else if (file) {
      setActiveRightPanel("side-panel");
      openSidePanelFile(file.key);
    } else setActiveRightPanel("side-panel");
  }
  function closePanelThread(id: string) {
    leavePanelThread(id, () => props.threads?.side.onClose(id));
  }
  function movePanelThreadToChat(id: string) {
    leavePanelThread(id, () => props.threads?.side.onToChat(id));
  }
  function moveThreadToPanel(id: string) {
    props.threads?.side.onToSide(id);
    openPanelThread(id);
  }
  createEffect(
    () => ({
      shown: activeRightPanel() === "thread" ? shownPanelThreadId() : null,
      requested: activeRightPanel() === "thread" ? panelThreadId() : null,
      ids: sideThreadIds(),
      pane: sidePanel().panes.at(-1),
      file: sidePanel().files.at(-1)?.key,
    }),
    (next, previous) => {
      if (next.shown !== null || !previous?.shown || next.requested !== previous.shown) return;
      const index = previous.ids.indexOf(previous.shown);
      const thread = next.ids[Math.min(Math.max(index, 0), next.ids.length - 1)];
      if (thread) openPanelThread(thread);
      else if (next.pane) openSidePanelPane(next.pane);
      else if (next.file) {
        setActiveRightPanel("side-panel");
        openSidePanelFile(next.file);
      }
    },
  );
  const shownSubagentId = () => (paneShown("subagent") ? panelSubagentId() : null);
  function toggleSubagentPanel(subagentId: string) {
    if (shownSubagentId() === subagentId) closeSidePanelPane("subagent");
    else openSubagentPanel(subagentId);
  }
  function closeSidePanelPane(pane: SidePanelPane) {
    sidePanelPaneActions[pane]?.release?.();
    if (paneSplit(pane)) {
      removeSplitPane(pane);
      return;
    }
    const shown = sidePanelOpen() && sidePanel().selected === pane;
    const next = removeSidePanelPane(pane);
    if (shown) showSidePanelInPlaceOf(next);
  }
  function closeBrowserPane() {
    if (paneSplit("browser")) removeSplitPane("browser");
    else showSidePanelInPlaceOf(removeSidePanelPane("browser"));
  }
  function dropBrowserPane() {
    if (paneSplit("browser")) removeSplitPane("browser");
    else if (sidePanel().panes.includes("browser")) removeSidePanelPane("browser");
  }
  function showSidePanelInPlaceOf(next: SidePanelPane | null) {
    const thread = sideThreadIds()[0];
    const file = sidePanel().files.at(-1);
    if (next) openSidePanelPane(next);
    else if (thread) openPanelThread(thread);
    else if (file) {
      setActiveRightPanel("side-panel");
      openSidePanelFile(file.key);
    } else setActiveRightPanel("side-panel");
  }
  function closeSidePanelFile(key: string) {
    const shown = filePreviewOpen() && sidePanel().file === key;
    const next = removeSidePanelFile(key);
    if (!shown) return;
    clearSidebarFilePreview();
    if (next) {
      setActiveRightPanel("side-panel");
      openSidePanelFile(next);
      return;
    }
    const pane = sidePanel().panes.at(-1);
    const thread = sideThreadIds()[0];
    if (pane) openSidePanelPane(pane);
    else if (thread) openPanelThread(thread);
    else setActiveRightPanel("side-panel");
  }
  function closeShownSidePanelFile() {
    const key = sidePanel().file;
    if (key) closeSidePanelFile(key);
  }
  const viewIsMounted = createScopeGuard();
  let attachmentPicker: HTMLInputElement | undefined;
  const ownMessagesBefore = new Map<string, ReadonlySet<string>>();
  const readerKnown = () =>
    (props.presence.serverId === null || props.presence.serverId === props.server?.id) &&
    props.presence.members.some((member) => props.isOwnSender(member.id));
  const ownMessage = (message: AgentMessage) =>
    channel
      ? channel.ownMessage(message)
      : message.author === "you" &&
        (!message.senderMember || !readerKnown() || props.isOwnSender(message.senderMember.id));
  const awaitsArrival = (send: PendingSend) =>
    !send.messageId &&
    (channel ? send.state === "sending" || send.unconfirmed : send.state === "sending" && !send.queued);
  const arrivedSentIds = createMemo((): ReadonlyMap<string, string> => {
    const found = new Map<string, string>();
    const sends = currentPendingSends();
    const waiting = sends.filter(awaitsArrival);
    for (const id of ownMessagesBefore.keys())
      if (!waiting.some((send) => send.clientMessageId === id)) ownMessagesBefore.delete(id);
    if (waiting.length === 0) return found;
    const own = props.messages.filter(ownMessage);
    const taken = new Set(sends.flatMap((send) => (send.messageId ? [send.messageId] : [])));
    for (const send of waiting) {
      const before = ownMessagesBefore.get(send.clientMessageId);
      if (!before) {
        ownMessagesBefore.set(
          send.clientMessageId,
          new Set((channel ? own : props.messages).map((message) => message.id)),
        );
        continue;
      }
      const after = own.filter((message) => !before.has(message.id) && !taken.has(message.id));
      const match = channel
        ? (after.find((message) => message.body.trim() === send.text.trim()) ??
          (waiting.length === 1 && !send.unconfirmed ? after[0] : undefined))
        : onlySentCopy(after, send);
      if (!match) continue;
      found.set(send.clientMessageId, match.id);
      taken.add(match.id);
    }
    return found;
  });
  const sentMessageId = (send: PendingSend) => send.messageId ?? arrivedSentIds().get(send.clientMessageId) ?? null;
  const drawnHostIds = createMemo(() =>
    currentPendingSends().some((send) => sentMessageId(send))
      ? new Set([
          ...props.messages.map((message) => message.id),
          ...presentedQueueDeliveries().map((delivery) => delivery.id),
        ])
      : new Set<string>(),
  );
  const pendingMessages = createMemo(() =>
    currentPendingSends()
      .filter((send) => {
        const messageId = sentMessageId(send);
        return !(messageId && drawnHostIds().has(messageId));
      })
      // Fork (docs/fork/FEATURES.md #132): a queued send waits in the queue panel (queue-store's
      // sending rows), however slow the host is; only a failed one shows here, where retry lives.
      .filter((send) => !send.queued || send.state === "failed")
      .map(pendingSendMessage),
  );
  const pendingSendsHeldByFailed = createMemo(
    () => currentPendingSends().find(pendingSendHoldsQueue)?.state === "failed",
  );
  const pendingSendFor = (messageId: string | undefined) =>
    messageId?.startsWith(PENDING_SEND_ID_PREFIX)
      ? currentPendingSends().find((send) => `${PENDING_SEND_ID_PREFIX}${send.clientMessageId}` === messageId)
      : undefined;
  const handedOverRowKeys = createMemo<ReadonlyMap<string, string>>((previous = new Map()) => {
    const sends = currentPendingSends();
    const stillHandedOver = ([messageId, rowKey]: readonly [string, string]) => {
      const send = sends.find((candidate) => `${PENDING_SEND_ID_PREFIX}${candidate.clientMessageId}` === rowKey);
      return !send || sentMessageId(send) === messageId;
    };
    const kept = [...previous].filter(stillHandedOver);
    const current = kept.length === previous.size ? previous : new Map(kept);
    const usedKeys = new Set(current.values());
    const sent = sends.flatMap((send) => {
      const messageId = sentMessageId(send);
      const rowKey = `${PENDING_SEND_ID_PREFIX}${send.clientMessageId}`;
      if (!messageId || current.has(messageId) || usedKeys.has(rowKey)) return [];
      usedKeys.add(rowKey);
      return [[messageId, rowKey] as const];
    });
    return sent.length ? new Map([...current, ...sent]) : current;
  });
  createEffect(
    () => ({
      target: currentTarget(),
      confirmed: currentPendingSends().flatMap((send) => {
        const messageId = send.unconfirmed ? arrivedSentIds().get(send.clientMessageId) : undefined;
        return messageId ? [{ clientMessageId: send.clientMessageId, messageId }] : [];
      }),
    }),
    ({ target, confirmed }) => {
      if (!target) return;
      for (const send of confirmed) pendingSends.confirm(target, send.clientMessageId, send.messageId);
    },
  );
  createEffect(
    () => ({
      target: currentTarget(),
      sent: currentPendingSends().some((send) => send.state === "sent" || (send.unconfirmed && send.messageId)),
      drawnIds: drawnHostIds(),
    }),
    ({ target, sent, drawnIds }) => {
      if (target && sent) pendingSends.settle(target, drawnIds);
    },
  );
  // Fork (docs/fork/FEATURES.md, "#189 A sent message never comes back at the end of the chat"): `settle` above
  // runs for the open chat only; a send whose receipt came while its chat was in the background is settled when
  // the chat opens, so its "sending" row never comes back below the latest reply.
  createEffect(
    () => {
      const target = currentTarget();
      return target ? composerDraftKey(target) : undefined;
    },
    (key) => {
      const target = key === undefined ? undefined : untrack(currentTarget);
      if (target) pendingSends.settleReceived(target);
    },
  );
  // Fork (docs/fork/FEATURES.md #144): the chat is hidden while it opens (`beginOpening`).
  // Keep a synchronous mirror alongside the Solid 2 signal so effects in the same batch see opening immediately.
  let isChatOpening = false;
  /** Fork (perf-streaming): set once the bottom slide exists (below); read by the virtualizer's row range. */
  let rowsDrawnBelowBy = (): number => 0;
  const [chatOpening, setChatOpening] = createSignal(false);
  // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the chat came into view in
  // the click's own task, so the frame after the click shows it at once, without the fade-in.
  const [chatOpenedInstantly, setChatOpenedInstantly] = createSignal(false);
  const missingSentMessageIds = createMemo(() => {
    const drawnIds = drawnHostIds();
    return (
      currentPendingSends()
        // Fork (#132): a queued send never shows in the chat (it waits in the queue panel), so only direct sends.
        .filter((send) => send.state === "sent" && !send.queued)
        .flatMap((send) => {
          const messageId = sentMessageId(send);
          return messageId && !drawnIds.has(messageId) ? [messageId] : [];
        })
        .join("\n")
    );
  });
  createEffect(
    () => ({
      missing: missingSentMessageIds(),
      agentId: untrack(() => currentTarget()?.agentId),
      readMissing: untrack(() => props.onSentMessageMissing),
    }),
    ({ missing, agentId, readMissing }) => {
      if (!missing || !agentId || !readMissing) return;
      const messageIds = missing.split("\n");
      const sentSince = Math.min(
        ...untrack(currentPendingSends)
          .filter((send) => send.messageId !== null && messageIds.includes(send.messageId))
          .map((send) => Date.parse(send.createdAt)),
      );
      let stopped = false;
      const lastDelay = SENT_MESSAGE_CHECK_DELAYS_MS.at(-1);
      const timers = SENT_MESSAGE_CHECK_DELAYS_MS.map((delay) =>
        window.setTimeout(() => {
          const read = readMissing(agentId, messageIds, sentSince).catch(() => []);
          if (delay !== lastDelay) return;
          void read.then((absentIds) => {
            if (!stopped) unconfirmAbsentSends(agentId, absentIds);
          });
        }, delay),
      );
      return () => {
        stopped = true;
        for (const timer of timers) window.clearTimeout(timer);
      };
    },
  );
  function unconfirmAbsentSends(agentId: string, absentIds: readonly string[]): void {
    const target = currentTarget();
    if (!target || target.agentId !== agentId || absentIds.length === 0) return;
    const known = new Set([
      ...props.messages.map((message) => message.id),
      ...(props.queue?.deliveries ?? []).map((delivery) => delivery.id),
    ]);
    pendingSends.unconfirmAbsent(target, new Set(absentIds.filter((messageId) => !known.has(messageId))));
  }
  const ownSendTimes = createMemo<ReadonlyMap<string, number>>((previous = new Map()) => {
    const sent = currentPendingSends().flatMap((send) => {
      const messageId = sentMessageId(send);
      return messageId && !previous.has(messageId) ? [[messageId, Date.parse(send.createdAt)] as const] : [];
    });
    return sent.length ? new Map([...previous, ...sent]) : previous;
  });
  const arrivalPlacedSendIds = createMemo(
    () =>
      new Set(
        currentPendingSends()
          .filter((send) => !send.queued && (send.state === "sending" || send.state === "sent"))
          .map((send) => `${PENDING_SEND_ID_PREFIX}${send.clientMessageId}`),
      ),
  );
  const scroll = createScrollStore({
    props,
    drawsAllRows: () => chatSearchOpen() && !props.onSearchMessages,
    opening: () => isChatOpening || chatOpening(),
    keepsLoadedRows: () => composer.replyTarget() !== undefined,
    markingRead,
    setMarkingRead,
    setComposerError: setScopedComposerError,
    pendingMessages,
    arrivalPlacedSendIds,
    ownSendTimes,
    handedOverRowKeys,
    elements: {
      scrollElement: () => scrollElement,
      virtualRoot: () => virtualRoot,
      unreadMessagesDivider: () => unreadMessagesDivider,
    },
    sticky: {
      getStickToLatest: () => stickToLatest,
      setStickToLatest,
      getCurrentUnreadCount: () => currentUnreadCount,
      followLatest: (element) => pinConversationBottom(element),
      openAt: () => readingOpenAt(),
      openedAt: () => noteOpenedInTask(),
      placesView: (element) => answerStart.place(element),
      readerDragging: () => readerDragging,
      drawnBelowBy: () => rowsDrawnBelowBy(),
    },
  });
  const {
    scrollFades,
    showScrollToLatest,
    unreadDividerVisible,
    newMessageCount,
    clearNewMessages,
    messageVirtualizer,
    timelineMessages,
    toggleRoutineRun,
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
    jumpToLatestMessage,
  } = scroll;
  const replyJump = createReplyJumpStore({
    props,
    scrollElement: () => scrollElement,
    timelineIndexById,
    scrollToIndex: (index) => messageVirtualizer.scrollToIndex(index),
    setStickToLatest,
  });
  const search = createSearchStore({
    props,
    chatSearchOpen,
    chatSearchQuery,
    activeChatSearchIndex,
    scrollElement: () => scrollElement,
    revealMatch: () => setStickToLatest(false),
    drawMessage: (messageId) => {
      const index = timelineIndexById().get(messageId);
      return index !== undefined && scrollNearRow(index);
    },
    setChatSearchOpen,
    setChatSearchQuery,
    chatSearchMatches,
    setChatSearchMatches,
    chatSearchMessageIds,
    setChatSearchMessageIds,
    setChatSearchTotal,
    setActiveChatSearchIndex,
  });
  const { closeChatSearch, moveChatSearch, setChatSearchInputElement } = search;
  const [threadSearchOpen, setThreadSearchOpen] = createSignal(false);
  const [threadSearchQuery, setThreadSearchQuery] = createSignal("");
  const [threadSearchMatches, setThreadSearchMatches] = createSignal<ChatSearchMatch[]>([]);
  const [activeThreadSearchIndex, setActiveThreadSearchIndex] = createSignal(-1);
  const [threadSearchMessageIds, setThreadSearchMessageIds] = createSignal<string[]>([]);
  const [threadScrollElement, setThreadScrollElement] = createSignal<HTMLElement>();
  const [threadSearchReveal, setThreadSearchReveal] = createSignal(0);
  const threadSearch = createSearchStore({
    props: {
      get messages() {
        return props.threads?.conversation?.messages.map((message) => ({ id: message.id, body: message.text })) ?? [];
      },
    },
    chatSearchOpen: threadSearchOpen,
    chatSearchQuery: threadSearchQuery,
    activeChatSearchIndex: activeThreadSearchIndex,
    scrollElement: threadScrollElement,
    revealMatch: () => setThreadSearchReveal((count) => count + 1),
    drawMessage: () => false,
    setChatSearchOpen: setThreadSearchOpen,
    setChatSearchQuery: setThreadSearchQuery,
    chatSearchMatches: threadSearchMatches,
    setChatSearchMatches: setThreadSearchMatches,
    chatSearchMessageIds: threadSearchMessageIds,
    setChatSearchMessageIds: setThreadSearchMessageIds,
    setChatSearchTotal: () => undefined,
    setActiveChatSearchIndex: setActiveThreadSearchIndex,
  });
  createEffect(
    () => {
      const open = props.threads?.open;
      return open === undefined ? undefined : (open?.id ?? null);
    },
    () => {
      if (untrack(threadSearchOpen)) threadSearch.closeChatSearch(false);
    },
  );
  createEffect(threadSearchOpen, (open) => {
    if (open && untrack(chatSearchOpen)) closeChatSearch(false);
  });
  const sidePanelMaximized = () => sidePanelOpen() && sidePanel().maximized;
  const handleChatSearchShortcut = (event: KeyboardEvent) => {
    if (sidePanelMaximized()) return;
    (sideThreadOpen() ? threadSearch : search).handleChatSearchShortcut(event);
  };
  const threadQueue = createThreadQueue({
    props,
    threadDrafts: controller.threadDrafts,
    setThreadDrafts: controller.setThreadDrafts,
    edit: controller.threadQueueEdit,
    setEdit: controller.setThreadQueueEdit,
    persist: persistDrafts,
  });
  const threadComposer = createThreadComposerActions({
    props,
    threadDrafts: controller.threadDrafts,
    setThreadDrafts: controller.setThreadDrafts,
    pastePreviews,
    setPastePreviews,
    draftLocked: threadQueue.draftLocked,
    keepsAttachment: threadQueue.keepsAttachment,
  });
  const messagePins = createMessagePinsStore({ props });
  const [threadFocusRequest, setThreadFocusRequest] = createSignal(0);
  const [besideFocusRequest, setBesideFocusRequest] = createSignal(0);
  const requestThreadFocus = () => setThreadFocusRequest((current) => current + 1);
  const voice = createVoiceStore({
    props,
    resources,
    voicePhase,
    setVoicePhase,
    setVoiceModelProgress,
    voiceElapsedSeconds,
    setVoiceElapsedSeconds,
    setVoiceLiveTranscript,
    voiceThreadKey,
    setVoiceThreadKey,
    setVoiceLevels,
    drafts,
    setDrafts,
    setConversationErrors,
    setComposerError: setScopedComposerError,
    setComposerFocusRequest,
    clearConversationError,
    setConversationError,
    viewIsMounted,
    setVoiceStopNotice: (target, notice) =>
      setVoiceStopNotice((current) =>
        notice
          ? { ...target, notice }
          : current?.agentId === target.agentId && current.serverId === target.serverId
            ? null
            : current,
      ),
    offerVoiceLanguageChoice: (target) => {
      if (claimVoiceLanguageNotice()) setVoiceLanguageChoice(target);
    },
    hooks: {
      saveEdit: (...args) => actions.saveQueuedMessageEdit(...args),
      submit: (...args) => actions.submitMessage(...args),
      restoreTranscript: (...args) => composer.restoreVoiceTranscript(...args),
    },
    thread: {
      openDraftKey: () => threadComposer.openDraftKey(),
      besideDraftKey,
      appendTranscript: (key, text) => {
        threadComposer.setText(key, appendVoiceTranscript(threadComposer.draft(key).text, text));
        requestDraftFocus(key);
      },
      send: async (key) => {
        flush();
        const threads = props.threads;
        if (!threads) return;
        const besideId =
          key !== threadComposer.openDraftKey() && key === besideDraftKey() ? shownPanelThreadId() : null;
        const destination = besideId === null ? threads : threads.side.thread(besideId);
        if (!destination || (besideId === null && threadComposer.openDraftKey() !== key)) return;
        if (threadQueue.editsDraft(key)) {
          await threadComposer.importsEnded(key);
          await threadQueue.save(key);
        } else await threadComposer.send(destination, threadComposer.draft(key).text.trim(), key);
        requestDraftFocus(key);
      },
      reportError: (message) => actionToast.error(message),
      reportStop: (notice) => toast.warning(voiceStopNoticeText(notice)),
    },
  });
  const { startVoiceRecording, stopVoiceRecording, stopVoiceRecordingAndSend, cancelVoiceRecording } = voice;
  const branchThread = async (sourceTaskId: string | null, messageId: string) => {
    const onBranch = props.threads?.onBranch;
    if (!onBranch || !(await onBranch(sourceTaskId, messageId))) return;
    flush();
    setThreadFocusRequest((current) => current + 1);
  };
  const startNewThread = () => {
    const onNew = props.threads?.header.onNew;
    if (!onNew) return;
    onNew();
    flush();
    requestThreadFocus();
  };
  const openNeighborThread = (offset: 1 | -1): boolean => {
    const header = props.threads?.header;
    if (!header || header.tabs.length === 0) return false;
    const order = [MAIN_THREAD_ID, ...header.tabs.map((tab) => tab.id)];
    const index = Math.max(0, order.indexOf(header.activeId));
    const next = order[(index + offset + order.length) % order.length];
    if (next === undefined || next === header.activeId) return false;
    header.onOpen(next);
    flush();
    requestThreadFocus();
    return true;
  };
  const focusComposer = (): boolean => {
    if (sideThreadOpen()) requestThreadFocus();
    else setComposerFocusRequest((value) => value + 1);
    return true;
  };
  const threadShortcutAction = (event: KeyboardEvent): (() => boolean) | undefined => {
    if (matchesShortcut(event, "newThread"))
      return () => {
        if (!props.threads?.header.canStartNew) return false;
        startNewThread();
        return true;
      };
    if (matchesShortcut(event, "previousThread")) return () => openNeighborThread(-1);
    if (matchesShortcut(event, "nextThread")) return () => openNeighborThread(1);
    if (matchesShortcut(event, "focusComposer")) return focusComposer;
    return undefined;
  };
  const handleThreadShortcut = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat) return;
    if (insideOverlay(event.target)) return;
    const action = threadShortcutAction(event);
    if (!action?.()) return;
    event.preventDefault();
    event.stopPropagation();
  };
  function besideDraftKey(): string | undefined {
    const id = activeRightPanel() === "thread" ? shownPanelThreadId() : null;
    return id === null ? undefined : threadComposer.sideDraftKey(id);
  }
  function requestDraftFocus(key: string): void {
    if (threadComposer.openDraftKey() === key) setThreadFocusRequest((current) => current + 1);
    else if (besideDraftKey() === key) setBesideFocusRequest((current) => current + 1);
  }
  const threadDraftShown = (key: string | undefined) =>
    key === threadComposer.openDraftKey() || (key !== undefined && key === besideDraftKey());
  const threadVoiceOwned = (key: string | undefined) =>
    key !== undefined && voicePhase() !== "idle" && voiceThreadKey() === key;
  createEffect(
    () => ({ shown: threadDraftShown(voiceThreadKey()), recording: voicePhase() === "recording" }),
    ({ shown, recording }) => {
      if (recording && !shown) stopVoiceRecording();
    },
  );
  const voiceLiveText = () => {
    const live = voiceLiveTranscript();
    return live &&
      live.threadKey === undefined &&
      live.agentId === conversationOwnerId(props) &&
      live.serverId === (props.server?.id ?? "local")
      ? live.text
      : "";
  };
  const threadVoiceLiveText = (key: string | undefined) => {
    const live = voiceLiveTranscript();
    return live && key !== undefined && live.threadKey === key ? live.text : "";
  };
  const threadVoice = (key: string | undefined): AgentThreadVoice | undefined => {
    if (props.runtime) return undefined;
    const owned = threadVoiceOwned(key);
    return {
      phase: owned ? voicePhase() : "idle",
      blocked: (!owned && voicePhase() !== "idle") || voiceConversationOpen(),
      liveText: threadVoiceLiveText(key),
      levels: voiceLevels(),
      elapsedSeconds: voiceElapsedSeconds(),
      modelProgress: voiceModelProgress(),
      onStart: () => {
        if (key !== undefined) void startVoiceRecording(key);
      },
      onCancel: cancelVoiceRecording,
      onFinish: stopVoiceRecording,
      onSend: stopVoiceRecordingAndSend,
    };
  };
  const shownVoiceStopNotice = () => {
    const stopped = voiceStopNotice();
    return stopped &&
      stopped.agentId === conversationOwnerId(props) &&
      stopped.serverId === (props.server?.id ?? "local")
      ? stopped.notice
      : null;
  };
  const dismissVoiceStopNotice = () => setVoiceStopNotice(null);
  const voiceLanguageNotice = () => {
    const offered = voiceLanguageChoice();
    return Boolean(
      offered && offered.agentId === conversationOwnerId(props) && offered.serverId === (props.server?.id ?? "local"),
    );
  };
  const dismissVoiceLanguageNotice = () => setVoiceLanguageChoice(null);
  const chooseOtherVoiceLanguage = async () => {
    const target = voiceLanguageChoice();
    setVoiceLanguageChoice(null);
    if (!target) return;
    const voice = conversationRuntime(props).voice;
    const { t, errorMessage } = currentText();
    try {
      const { preferredLanguages } = await voice.getSettings();
      await voice.setSettings({ modelId: "whisper-turbo", language: AUTOMATIC_VOICE_LANGUAGE, preferredLanguages });
    } catch (error) {
      setConversationError(target, errorMessage(error, t("settings.voice.saveFailed")));
      return;
    }
    try {
      const status = await voice.downloadModel({ modelId: "whisper-turbo" });
      if (status.phase === "error")
        setConversationError(target, errorMessage(status.message, t("settings.voice.downloadFailed")));
    } catch (error) {
      setConversationError(target, errorMessage(error, t("settings.voice.downloadFailed")));
    }
  };
  createEffect(
    () => shownVoiceStopNotice() !== null && !currentDraft().text.trim(),
    (emptied) => {
      if (emptied) dismissVoiceStopNotice();
    },
  );
  const [promptComposerAnswer, setPromptComposerAnswer] = createSignal<QuestionPromptComposerAnswer>();
  const registerPromptComposerAnswer = (answer: QuestionPromptComposerAnswer) => {
    setPromptComposerAnswer(() => answer);
    return () => setPromptComposerAnswer((current) => (current === answer ? undefined : current));
  };
  const [unsavedKey, setUnsavedKey] = createSignal<() => Promise<boolean>>();
  const [heldKeySend, setHeldKeySend] = createSignal<() => void>();
  const keepUnsavedKey = (save: (() => Promise<boolean>) | undefined) => {
    setUnsavedKey(() => save);
    if (!save) setHeldKeySend(undefined);
  };
  const unsavedKeyDialogOpen = () => heldKeySend() !== undefined && unsavedKey() !== undefined;
  const holdForUnsavedKey = (resend: () => void) => {
    if (!unsavedKey()) return false;
    setHeldKeySend(() => resend);
    return true;
  };
  async function saveKeyAndSend(): Promise<void> {
    const save = unsavedKey();
    const resend = heldKeySend();
    if (!save || !resend) return;
    const saved = await save();
    setHeldKeySend(undefined);
    if (saved) resend();
  }
  function sendWithoutKey(): void {
    const resend = heldKeySend();
    setHeldKeySend(undefined);
    resend?.();
  }
  const cancelUnsavedKeySend = () => setHeldKeySend(undefined);
  const openPromptKey = () => promptRequestKey(props.prompt?.turnId, props.prompt?.requestId);
  const openChatKey = () => {
    const open = props.threads?.open;
    const thread = open === undefined ? "\u0001" : (open?.id ?? "");
    return `${agentConversationKey(props.server?.id ?? "local", conversationOwnerId(props) ?? "")}\u0000${thread}`;
  };
  const composerHasText = () => Boolean(currentDraft().text.trim() || voiceLiveText().trim());
  const [draftHeldPromptKey, setDraftHeldPromptKey] = createSignal<string | null>(null);
  let unsentPromptAnswer: { chat: string; key: string; text: string } | undefined;
  const typedPromptAnswers = new Map<string, Record<string, string>>();
  const typedPromptAnswersKey = () => {
    const key = openPromptKey();
    return key === null ? null : JSON.stringify([openChatKey(), key]);
  };
  const keepTypedPromptAnswers = (drafts: Record<string, string> | undefined) => {
    const key = typedPromptAnswersKey();
    if (key === null) return;
    if (drafts) typedPromptAnswers.set(key, drafts);
    else typedPromptAnswers.delete(key);
  };
  const typedPromptAnswersOfOpenPrompt = () => {
    const key = typedPromptAnswersKey();
    return key === null ? undefined : typedPromptAnswers.get(key);
  };
  const keepUnsentPromptAnswer = (text: string | undefined) => {
    const key = openPromptKey();
    unsentPromptAnswer = text === undefined || key === null ? undefined : { chat: openChatKey(), key, text };
  };
  createEffect(
    () => ({ chat: openChatKey(), key: openPromptKey(), target: currentConversationTarget(props) }),
    ({ chat, key, target }) => {
      const unsent = unsentPromptAnswer;
      if (!unsent || unsent.chat !== chat || unsent.key === key || !target) return;
      unsentPromptAnswer = undefined;
      const draftKey = composerDraftKey(target);
      setDrafts((current) => ({
        ...current,
        [draftKey]: appendDraftText(current[draftKey] ?? EMPTY_DRAFT, unsent.text),
      }));
    },
  );
  let lastOpenPrompt: { chat: string; key: string | null } | undefined;
  createEffect(
    () => {
      return {
        chat: openChatKey(),
        key: openPromptKey(),
        hasText: untrack(composerHasText),
      };
    },
    ({ chat, key, hasText }) => {
      const arrived = lastOpenPrompt?.chat === chat && lastOpenPrompt.key !== key;
      lastOpenPrompt = { chat, key };
      if (arrived && key && hasText) setDraftHeldPromptKey(key);
    },
  );
  createEffect(
    () => draftHeldPromptKey() !== null && draftHeldPromptKey() === openPromptKey() && !composerHasText(),
    (released) => {
      if (released) setDraftHeldPromptKey(null);
    },
  );
  const composerPromptAnswer = () => {
    const key = draftHeldPromptKey();
    return key !== null && key === openPromptKey() ? undefined : promptComposerAnswer();
  };
  const actions = createComposerActions({
    props,
    sideThreadOpen,
    attachmentBusy,
    uploadFailed,
    syncAttachmentImports,
    setPastePreviews,
    attachmentImports: resources.importTargetAgents,
    agentReady: () => agentReady() && !providerUpdateRequired(),
    drafts,
    setDrafts,
    editingAgentId,
    setEditingAgentId,
    editingServerId,
    setEditingServerId,
    editingDeliveryId,
    setEditingDeliveryId,
    editingEditId,
    setEditingEditId,
    editingDraftBackup,
    setEditingDraftBackup,
    editingOriginalAttachmentIds,
    setEditingOriginalAttachmentIds,
    editingPendingSave,
    setEditingPendingSave,
    persistQueueEdit: persistDrafts,
    submitting,
    setSubmitting,
    voicePhase,
    voiceThreadKey,
    setComposerError: setScopedComposerError,
    setComposerFocusRequest,
    setShowComposerActions,
    orderedQueuedDeliveries,
    presentedQueueDeliveries,
    typing: {
      get idleTimer() {
        return resources.typingIdleTimer;
      },
      set idleTimer(timer: ReturnType<typeof setTimeout> | undefined) {
        resources.typingIdleTimer = timer;
      },
      get agentId() {
        return resources.typingAgentId;
      },
      set agentId(id: string | null) {
        resources.typingAgentId = id;
      },
    },
    voice: {
      get agentId() {
        return resources.voiceAgentId;
      },
      get serverId() {
        return resources.voiceServerId;
      },
      get submitRequest() {
        return resources.voiceSubmitRequest;
      },
      set submitRequest(request:
        | {
            agentId: string;
            serverId: string;
            draft: ComposerDraft;
            queuedEdit: { deliveryId: string; originalAttachmentIds: string[] } | undefined;
          }
        | undefined,) {
        resources.voiceSubmitRequest = request;
      },
    },
    stopComposerTyping: controller.stopComposerTyping,
    stopVoiceRecording,
    currentTarget,
    currentDraft,
    currentEditingDeliveryId,
    clearConversationError,
    clearSubmittedDraft: (target, submitted) => {
      controller.clearPromptSuggestion(composerDraftKey(target));
      clearSubmittedDraft(target, submitted);
    },
    setConversationError,
    followSentMessage,
    pendingSends,
    attachmentPicker: () => attachmentPicker,
    promptComposerAnswer: composerPromptAnswer,
    holdForUnsavedKey,
  });
  const {
    updateTeamTyping,
    addAttachments,
    pasteFiles,
    releaseCutAttachments,
    openAttachmentPicker,
    editQueuedMessage,
    cancelQueuedMessageEdit,
    endQueuedMessageEdit,
    reorderPresentedQueue,
    submitComposer,
    submitComposerWithContext,
    steerComposer,
    queueComposer,
    composerAnswersPrompt,
    composerAnswerStep,
    sendSelectionInstruction,
    queueSelectionNote,
    removeSelectionNote,
    editSelectionNote,
    sendCardMessage,
    sendCardReplyNow,
    sendCardFile,
    retryPendingSend,
    editPendingSend,
    dismissPendingSend,
  } = actions;
  // Fork (docs/fork/FEATURES.md, "video-comments"): frame comments of full-screen chat videos, in the pile.
  const videoReview = createVideoCommentActions({
    channel: Boolean(channel),
    drafts,
    currentTarget,
    currentDraft,
    setDrafts,
    currentEditingDeliveryId,
  });
  createEffect(
    () => {
      const deliveryId = currentEditingDeliveryId();
      if (submitting() || deliveryId === null || props.queue?.agentId !== props.agent?.id) return null;
      const delivery = props.queue?.deliveries.find((item) => item.id === deliveryId);
      if (
        !delivery ||
        delivery.status === "queued" ||
        delivery.editing ||
        (delivery.status !== "cancelled" && editingPendingSave())
      )
        return null;
      return delivery;
    },
    (ended) => {
      if (ended) endQueuedMessageEdit(ended);
    },
  );
  const messageActions = createMessageActions({
    props,
    installedSkills,
    currentDraft,
    updateCurrentDraft,
    currentTarget,
    editingAgentId,
    editingServerId,
    editingDeliveryId,
    editingPendingSave,
    setOpenReactionMessageId,
    setExpandedEmojiMessageId,
    copiedMessageId,
    setCopiedMessageId,
    setComposerError: setScopedComposerError,
    setComposerFocusRequest,
  });
  const {
    replyToMessage,
    addPageText,
    setPageContext,
    reactToMessage,
    withPendingReaction,
    copyMessage,
    messageText,
    removeAttachment,
  } = messageActions;
  const settings = createSettingsStore({
    props,
    runtimeSettingsAttempts: resources.runtimeSettingsAttempts,
    runtimeSettingsSaveTails: resources.runtimeSettingsSaveTails,
    settingsProvider,
    setSettingsProvider,
    settingsModel,
    setSettingsModel,
    settingsReasoning,
    setSettingsReasoning,
    setComposerError: setScopedComposerError,
    viewIsMounted,
    saveAgentPatch,
  });
  const { updateRuntimeSettings, selectAndConfirmModel, selectAndConfirmReasoning } = settings;
  let scrollElement: HTMLDivElement | undefined;
  let virtualRoot: HTMLDivElement | undefined;
  let agentActivitySlot: HTMLDivElement | undefined;
  let requiredInteractionElement: HTMLElement | undefined;
  let scrollResizeObserver: ResizeObserver | undefined;
  // Fork (docs/fork/FEATURES.md #144): the one scroll anchor of the chat (chat-scroll-anchor.ts).
  let scrollAnchor: ScrollAnchor | undefined;
  const rowContentTop = (row: HTMLElement): number => {
    const list = virtualRoot;
    if (!list) return row.offsetTop;
    const offset = messageVirtualizer.itemOffset(Number(row.dataset.index));
    return offset === undefined ? list.offsetTop + row.offsetTop : list.offsetTop + offset;
  };
  function scrollNearRow(index: number): boolean {
    const start = messageVirtualizer.itemStart(index);
    if (start === undefined || !scrollElement) return false;
    scrollElement.scrollTop = Math.max(0, start - scrollElement.clientHeight / 2);
    return true;
  }
  function noteScrollAnchor(): void {
    scrollAnchor = scrollElement ? captureScrollAnchor(scrollElement, virtualRoot?.children, rowContentTop) : undefined;
  }
  /**
   * When the reader is scrolled up (`!stickToLatest`), keep the anchored row in place if content above
   * the viewport changed size without the virtualizer or reader already adjusting `scrollTop`.
   * When `stickToLatest` is true, bottom-follow (`pinConversationBottom`) is the single scroll owner.
   */
  function holdScrollAnchor(element: HTMLDivElement): void {
    if (element !== scrollElement || unreadOpening.holding || readerDragging || stickToLatest) return;
    const shift = scrollAnchorShift(element, scrollAnchor, rowContentTop, "content");
    if (shift !== 0) {
      element.scrollTop += shift;
      lastScrollTop = element.scrollTop;
      lastMaxScrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    }
    noteScrollAnchor();
  }
  // Fork (docs/fork/FEATURES.md #165): where the reader stopped in each chat (chat-scroll-memory.ts).
  let restoringReading: { chat: string; position: ChatReadingPosition; olderPages: number } | undefined;
  let settlingReading: { position: ChatReadingPosition; since: number; until: number } | undefined;
  const readingChat = (): string | undefined =>
    untrack(() => {
      const owner = conversationOwnerId(props);
      return owner ? chatScrollMemoryKey(props.server?.id ?? "local", owner, props.threads?.open?.id) : undefined;
    });
  /** The row at the top edge of the view and how far into it the view begins, or none at the latest. */
  function rememberReadingPosition(): void {
    if (restoringReading || untrack(chatOpening) || !scrollElement) return;
    const chat = readingChat();
    if (!chat) return;
    if (stickToLatest) {
      chatScrollMemory.forget(chat);
      return;
    }
    const anchor = scrollAnchor;
    const row = anchor?.element;
    if (!anchor || !(row instanceof HTMLElement) || !row.isConnected) return;
    const index = Number(row.dataset.index);
    const rows = untrack(timelineMessages);
    const message = Number.isInteger(index) ? rows[index] : undefined;
    if (!message) return;
    const next = rows.slice(index + 1, index + 4).map((entry) => entry.id);
    chatScrollMemory.remember(chat, readingPositionAt(message.id, anchor.scrollTop - anchor.top, next, Date.now()));
  }
  function startReadingPositionRestore(): void {
    const chat = readingChat();
    const position = chat ? chatScrollMemory.get(chat) : undefined;
    restoringReading = chat && position ? { chat, position, olderPages: 0 } : undefined;
    settlingReading = undefined;
    // No layout read here: this runs in the click, before the chat's rows are in.
    if (restoringReading)
      noteScroll("reading-position-restore", { rowKey: position?.rowKey, offset: position?.offset }, false);
  }
  /**
   * The row the virtualizer opens the chat at when it switches to it: the remembered row, so the rows of
   * that view are drawn at their known heights in the click's own task, not the latest rows first.
   */
  function readingOpenAt(): { index: number; offset: number } | undefined {
    const restore = restoringReading;
    if (!restore || restore.chat !== readingChat()) return undefined;
    const indexes = untrack(timelineIndexById);
    return readingPositionRow(restore.position, (key) => indexes.get(key));
  }
  /** The look of the chat at its remembered place, taken in the click's task when the virtualizer drew it there. */
  let readingOpenedLook: string | undefined;
  /**
   * The virtualizer drew and measured the rows of the opening chat's view (its latest rows, or the remembered
   * place) in the click's task. Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"):
   * when they are where they stay, with nothing in view still loading, the chat comes into view in this task,
   * so the frame after the click shows it fully, without hidden frames or a fade-in. Otherwise the look taken
   * now counts as the first of the opening's still frames (docs/fork/FEATURES.md #165).
   */
  function noteOpenedInTask(): void {
    const element = scrollElement;
    readingOpenedLook = undefined;
    if (!isChatOpening || !element || !untrack(() => props.loaded)) return;
    // The list starts lower or higher in this chat (content above it): its rows move once the virtualizer takes
    // the new start, so the opening waits for that in its first frames.
    if (Math.abs(calculateChatScrollMargin(element, virtualRoot) - untrack(scroll.virtualScrollMargin)) >= 0.5) {
      updateVirtualScrollMargin();
      return;
    }
    let placed: boolean;
    if (restoringReading) placed = placeReadingPosition(element);
    else if (stickToLatest && opensAtLatestNow()) {
      followConversationBottom(element);
      placed = true;
    } else return;
    const look = placed ? chatOpeningLook(element, virtualRoot?.children) : undefined;
    if (restoringReading) readingOpenedLook = look;
    if (look === undefined || waitsForChatExtras()) return;
    endOpening("instant", Math.round(performance.now() - openingStartedAt), true);
  }
  /** The opening chat stays at its latest: no NEW line it opens at (`unreadOpening`) is still to come. */
  function opensAtLatestNow(): boolean {
    const identity = `${props.server?.id ?? "local"}:${props.agent?.id ?? ""}`;
    if (unreadOpening.holding) return false;
    return unreadOpening.identity === identity ? !unreadOpening.pending : untrack(() => props.unreadCount) === 0;
  }
  /**
   * Puts the remembered row at the top edge of the view, as far into it as before, while the chat is still
   * hidden. False until the row is drawn there; an older page is loaded first when the row is not loaded.
   */
  function placeReadingPosition(element: HTMLDivElement, last = false): boolean {
    const restore = restoringReading;
    const list = virtualRoot;
    if (!restore || !list) return !restore;
    const indexes = untrack(timelineIndexById);
    const place = readingPositionPlace(
      restore.position,
      (key) => indexes.get(key),
      (index) => {
        const row = list.querySelector<HTMLElement>(`:scope > [data-index="${index}"]`);
        if (row) return { top: rowContentTop(row), drawn: true };
        const start = messageVirtualizer.itemStart(index);
        return {
          top: start === undefined ? undefined : list.offsetTop + start - messageVirtualizer.scrollMargin(),
          drawn: false,
        };
      },
    );
    if (place.kind === "wait") return false;
    if (place.kind === "missing") {
      if (props.loadingOlder && !last) return false;
      if (!last && props.hasOlder && props.onLoadOlder && restore.olderPages < READING_POSITION_OLDER_PAGES) {
        restore.olderPages += 1;
        props.onLoadOlder();
        return false;
      }
      giveUpReadingPosition(element, "row-missing");
      return true;
    }
    if (Math.abs(element.scrollTop - place.scrollTop) >= 0.5) element.scrollTop = place.scrollTop;
    return place.drawn && Math.abs(element.scrollTop - place.scrollTop) < 1;
  }
  function giveUpReadingPosition(element: HTMLDivElement | undefined, why: string): void {
    const restore = restoringReading;
    restoringReading = undefined;
    if (!restore) return;
    noteScroll("reading-position-lost", { why, rowKey: restore.position.rowKey });
    chatScrollMemory.forget(restore.chat);
    setStickToLatest(true);
    if (element) followConversationBottom(element);
  }
  /**
   * The chat comes into view: at the remembered place, also when its row is not drawn yet (rows that are
   * measured later above it keep the view where it is), or at the latest when that row is not loaded.
   */
  function finishReadingPositionRestore(): void {
    const element = scrollElement;
    const restore = restoringReading;
    if (restore && element) placeReadingPosition(element, true);
    const kept = restore !== undefined && restoringReading === restore;
    restoringReading = undefined;
    const now = performance.now();
    settlingReading = kept
      ? { position: restore.position, since: now, until: now + READING_POSITION_SETTLE_MS }
      : undefined;
  }
  /**
   * For a moment after it comes into view, rows that draw or load (images, diagrams) around the remembered
   * row keep that row where it is, in the same frame, until the reader scrolls.
   */
  function holdReadingPosition(element: HTMLDivElement): void {
    const settling = settlingReading;
    const list = virtualRoot;
    if (!settling || !list) return;
    if (
      stickToLatest ||
      readerDragging ||
      (readerIntent.at() ?? 0) >= settling.since ||
      performance.now() > settling.until
    ) {
      settlingReading = undefined;
      return;
    }
    const indexes = untrack(timelineIndexById);
    const place = readingPositionPlace(
      settling.position,
      (key) => indexes.get(key),
      (index) => {
        const row = list.querySelector<HTMLElement>(`:scope > [data-index="${index}"]`);
        return row ? { top: rowContentTop(row), drawn: true } : { top: undefined, drawn: false };
      },
    );
    if (place.kind === "place" && Math.abs(element.scrollTop - place.scrollTop) >= 0.5) {
      element.scrollTop = place.scrollTop;
      noteScrollAnchor();
    }
  }
  /**
   * Fork (docs/fork/FEATURES.md #165): a working chat's queue and waits still load after the click. A chat
   * that opens where the reader stopped does not wait for them: a queue panel that comes later only moves the
   * bottom edge of the view, and the rows at its top stay where they are.
   */
  const waitsForChatExtras = (): boolean =>
    !restoringReading &&
    untrack(
      () => props.extrasLoading === true && (Boolean(props.activeTurnId) || (props.queue?.deliveries.length ?? 0) > 0),
    );
  let unreadMessagesDivider: HTMLDivElement | undefined;
  let latestScrollFrame: number | undefined;
  let lastScrollTop = 0;
  let lastMaxScrollTop = 0;
  let readerLeftLatest = false;
  let readerDragging = false;
  // Fork (docs/fork/FEATURES.md #115): the reader's last wheel, key or touch, also when its scroll lands late.
  const readerIntent = createReaderScrollIntent({
    now: () => performance.now(),
    requestFrame: (run) => {
      const view = scrollElement?.ownerDocument.defaultView ?? window;
      const frame = view.requestAnimationFrame(run);
      return () => view.cancelAnimationFrame(frame);
    },
  });
  onCleanup(readerIntent.dispose);
  let lastTouchY: number | undefined;
  let currentUnreadCount = 0;
  let unreadOpening: {
    identity: string | undefined;
    pending: boolean;
    boundaryId: string | null | undefined;
    holding: boolean;
    settled: boolean;
  } = {
    identity: undefined,
    pending: false,
    boundaryId: undefined,
    holding: false,
    settled: false,
  };
  let conversationPanel: HTMLElement | undefined;
  const [browserSurface, setBrowserSurface] = createSignal<HTMLDivElement>();
  const [browserPaneSurface, setBrowserPaneSurface] = createSignal<HTMLDivElement>();
  const browserWindowShown = () => browserWindowOpen() && props.browserEnabled !== false;
  const shownBrowserSurface = () => {
    if (browserExpandedOpen()) return browserSurface();
    return browserWindowShown() ? undefined : browserPaneSurface();
  };
  const [messageLinkRelay, setMessageLinkRelay] = createSignal<{
    url: string;
    target: ConversationTarget;
    page: McpSignInRelayPage;
  } | null>(null);
  let browserResizeObserver: ResizeObserver | undefined;
  let browserBoundsListeners: AbortController | undefined;
  let browserVisibilityFrame: number | undefined;
  let browserBoundsFrame: number | undefined;
  let browserVisibilityGeneration = 0;
  let stickToLatest = true;
  let openingFrame: number | undefined;
  let openingStartedAt = 0;
  let lastConversationIdentity: string | undefined;
  let sentMessagePinUntil = 0;
  const bottomSlide = createBottomSlide(
    () => [virtualRoot, scrollElement?.querySelector<HTMLElement>(":scope > .conversation-live") ?? undefined],
    // Fork (perf-streaming): rows drawn below their place show rows above the view: keep those drawn.
    (from) => {
      if (from > 0) messageVirtualizer.redrawRows();
    },
  );
  const bottomDrop = createBottomDropTracker(bottomSlide);
  const chatRewrap = createRewrapFrames();
  /**
   * Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides keep the chat still"): the rows re-wrap when
   * the text column's width changes, not the scroll's. While a slide holds the column (chat-column-hold.ts)
   * the scroll's width moves and no row re-wraps; when the hold ends, the column re-wraps at a scroll width
   * that did not change in that frame. Either way the bottom pin's move is a re-wrap, not a fold to slide.
   */
  const textColumnWidth = (element: HTMLElement): number =>
    (virtualRoot?.parentElement === element ? virtualRoot.offsetWidth : 0) || element.clientWidth;
  rowsDrawnBelowBy = () => Math.max(0, bottomSlide.offset());
  /**
   * Fork (perf-streaming): the latest scroll position. A growth slide draws the rows below their place, and that
   * translate adds to `scrollHeight`; the content itself ends at the live row (status line), so the pin does
   * not chase the slide (each pin scrolled further and started a bigger slide).
   */
  function maxScrollTopOf(element: HTMLElement): number {
    const raw = Math.max(0, element.scrollHeight - element.clientHeight);
    if (bottomSlide.offset() <= 0.5) return raw;
    const live = element.querySelector<HTMLElement>(":scope > .conversation-live");
    if (!live || live.offsetParent !== element) return raw;
    const end = live.offsetTop + live.offsetHeight + (Number.parseFloat(getComputedStyle(element).paddingBottom) || 0);
    return Math.max(0, Math.min(raw, end - element.clientHeight));
  }
  const answerStart = createAnswerStartPlacement<HTMLDivElement>({
    scrollElement: () => scrollElement,
    offset: (element, messageId) => answerStartOffset(element, messageId, bottomSlide.offset()),
    readerMoved: (since) => readerDragging || sentMessagePinUntil > since || (readerIntent.at() ?? 0) >= since,
    cardWaits: (element) => requiredInteractionScrollTop(element) !== undefined,
    readerLeftLatest: () => readerLeftLatest,
    stickToLatest: () => stickToLatest,
    canFollow: () => !unreadOpening.holding && !readerDragging,
    leaveLatest: () => leaveLatest(),
    returnToLatest: () => setStickToLatest(true),
    follow: (element) => followConversationBottom(element),
    placed: (element) => {
      if (element !== scrollElement) return;
      // Fork (perf-streaming): a reply placed at its start moved every row up at once: slide them instead. The
      // slide starts first, so the virtualizer keeps the rows it still shows above the view drawn. Not while the
      // chat's width changes (the side panel slides, "The side panel and the chat move as one").
      if (chatRewrap.changed(textColumnWidth(element))) bottomSlide.finish();
      else if (!isChatOpening) bottomDrop.moved(lastScrollTop, element.scrollTop, element.clientHeight);
      if (!stickToLatest) messageVirtualizer.noteScrolledTo(element.scrollTop);
      lastScrollTop = element.scrollTop;
      lastMaxScrollTop = maxScrollTopOf(element);
      updateScrollFade(element);
      updateUnreadDividerVisibility();
    },
  });
  function followSentMessage(): void {
    setStickToLatest(true);
    sentMessagePinUntil = performance.now() + SENT_MESSAGE_PIN_MS;
  }
  function requiredInteractionScrollTop(element: HTMLDivElement): number | undefined {
    const card = requiredInteractionElement;
    if (!card?.matches(WAITING_QUESTION_CARD) || !element.contains(card)) return undefined;
    const style = getComputedStyle(card);
    const slideOffset = new DOMMatrixReadOnly(style.transform).m42;
    const cardTop = card.getBoundingClientRect().top - slideOffset - element.getBoundingClientRect().top;
    return Math.max(0, Math.round(element.scrollTop + cardTop - Number.parseFloat(style.scrollMarginTop)));
  }
  function latestScrollTop(element: HTMLDivElement): number {
    const bottom = maxScrollTopOf(element);
    const cardTop = requiredInteractionScrollTop(element);
    if (cardTop === undefined || element.scrollTop > cardTop + 1) return bottom;
    return Math.min(bottom, cardTop);
  }
  function followConversationBottom(element: HTMLDivElement, target = latestScrollTop(element)): void {
    if (Math.abs(element.scrollTop - target) >= 0.5) element.scrollTop = target;
    if (element === scrollElement) {
      // The rows moved down with the pin (content at the bottom got shorter): slide, don't jump. Fork
      // (docs/fork/FEATURES.md, "The side panel and the chat move as one"): not while the chat's width
      // changes (the side panel slides): every row re-wrapped and the latest message simply stays on
      // the bottom edge; sliding the rows from where the old wrap had them was a jump.
      if (chatRewrap.changed(textColumnWidth(element))) bottomSlide.finish();
      else if (stickToLatest && !isChatOpening)
        bottomDrop.moved(lastScrollTop, element.scrollTop, element.clientHeight);
      lastScrollTop = element.scrollTop;
      lastMaxScrollTop = maxScrollTopOf(element);
      followAnchorScroll(scrollAnchor, element);
    }
  }
  /**
   * Single authoritative bottom-pin when `stickToLatest` is true: pins `scrollTop` synchronously so
   * `virtualRoot` and `agentActivitySlot` stay locked together with zero lag, glide, or bounce.
   */
  function pinConversationBottom(element: HTMLDivElement): void {
    // Fork (docs/fork/FEATURES.md, "Hyper-smooth chat updates"): a new reply waits to be placed. Place it
    // here, in the same frame its row is laid out (this runs from the resize observer and the
    // virtualizer), not one frame later: a frame with the reply drawn but not yet placed showed the
    // reply and the status line pushed down, then a jump.
    if (element === scrollElement) noteNewAnswerBeforePin();
    if (element === scrollElement && answerStart.pending() && !isChatOpening) bottomDrop.painted(lastScrollTop);
    if (answerStart.place(element)) return;
    if (!stickToLatest || unreadOpening.holding || readerDragging) return;
    followConversationBottom(element);
  }
  let lastPanelAgentId: string | undefined;
  const [quoteRequest, setQuoteRequest] = createSignal<QuoteRequest | undefined>(undefined);
  let lastRuntimeSettingsSignature: string | undefined;
  async function saveAgentPatch(
    updates: Omit<UpdateAgentInput, "agentId">,
    targetAgentId = props.agent?.id,
  ): Promise<boolean> {
    const agentId = targetAgentId;
    if (!agentId) return false;
    await props.onUpdateAgent(agentId, updates);
    return true;
  }
  const [fastModeDraft, setFastModeDraft] = createSignal<{ agentId: string; fastMode: boolean; ultrafast: boolean }>();
  const fastMode = () => {
    const draft = fastModeDraft();
    return draft && draft.agentId === props.agent?.id ? draft.fastMode : props.agent?.fastMode === true;
  };
  const ultrafast = () => {
    const draft = fastModeDraft();
    return draft && draft.agentId === props.agent?.id ? draft.ultrafast : props.agent?.ultrafast === true;
  };
  const fastModeChange = () =>
    props.server?.kind === "local" ||
    serverSupportsCapability(props.server, AGENT_SPEED_CAPABILITY) ||
    serverSupportsCapability(props.server, AGENT_FAST_MODE_CAPABILITY)
      ? (next: boolean, nextUltrafast: boolean) => requestFastMode(next, nextUltrafast)
      : undefined;
  const [fastModeConfirmation, setFastModeConfirmation] = createSignal<string>();
  function requestFastMode(next: boolean, nextUltrafast: boolean): void {
    const agentId = props.agent?.id;
    if (next && agentId && settingsProvider() === "claude") {
      setFastModeConfirmation(agentId);
      return;
    }
    void changeFastMode(next, nextUltrafast);
  }
  createEffect(
    () => props.agent?.id,
    (agentId) => {
      if (agentId !== untrack(fastModeConfirmation)) setFastModeConfirmation(undefined);
    },
  );
  const fastModeConfirmationOpen = () => {
    const agentId = fastModeConfirmation();
    return agentId !== undefined && agentId === props.agent?.id;
  };
  function confirmFastMode(): void {
    if (!fastModeConfirmationOpen()) return;
    setFastModeConfirmation(undefined);
    void changeFastMode(true, false);
  }
  function cancelFastModeConfirmation(): void {
    setFastModeConfirmation(undefined);
  }
  async function changeFastMode(next: boolean, nextUltrafast: boolean): Promise<void> {
    const agentId = props.agent?.id;
    if (!agentId) return;
    const draft = { agentId, fastMode: next, ultrafast: next && nextUltrafast };
    setFastModeDraft(draft);
    setScopedComposerError(null);
    const { t, errorMessage } = currentText();
    let saved = false;
    let failure = t("composer.error.changeFastMode");
    try {
      saved = await saveAgentPatch({ fastMode: next, ...(draft.ultrafast ? { ultrafast: true } : {}) }, agentId);
    } catch (error) {
      failure = errorMessage(error, failure);
    }
    if (fastModeDraft() !== draft) return;
    setFastModeDraft(undefined);
    if (!saved && props.agent?.id === agentId) setScopedComposerError(failure);
  }

  onSettled(() => {
    const importSounds = createAttachmentImportSounds();
    const unsubscribeImport = conversationRuntime(props).agent.onAttachmentImport((event) => {
      if (event.type === "progress") {
        attachmentUploads.progress(event.requestId, event.sent);
        return;
      }
      const retried = event.type === "started" ? attachmentUploads.get(event.requestId) : undefined;
      const threadKey = event.type === "started" ? undefined : threadComposer.releaseImport(event.requestId);
      if (event.type === "started") {
        const sidebarTarget = retried ? undefined : resources.sidebarDropTarget;
        if (!retried && !sidebarTarget && threadComposer.openDraftKey() !== undefined) {
          if (threadComposer.claimImport(event.requestId, event.serverId, event.files))
            importSounds.started(event.requestId);
          return;
        }
        const target = retried?.target ?? sidebarTarget ?? currentTarget();
        if (target?.serverId === event.serverId) {
          resources.importTargetAgents.set(event.requestId, target);
          clearConversationError(target);
          importSounds.started(event.requestId);
          if (event.files.length > 0) attachmentUploads.start(event.requestId, target, event.files);
        }
        syncAttachmentImports();
        setScopedComposerError(null);
      } else if (threadKey !== undefined) {
        if (event.type === "error") {
          importSounds.cancel(event.requestId);
          conversationRuntime(props).agent.discardAttachmentImport?.(event.requestId);
          const { t, errorMessage } = currentText();
          actionToast.error(errorMessage(event.message, t("composer.upload.failed")));
        } else {
          if (event.attachments.length > 0) importSounds.finished(event.requestId, "success");
          else importSounds.cancel(event.requestId);
          threadComposer.addFiles(threadKey, event.serverId, event.attachments);
        }
      } else if (event.type === "error") {
        const target = resources.importTargetAgents.get(event.requestId);
        resources.importTargetAgents.delete(event.requestId);
        syncAttachmentImports();
        if (target) {
          importSounds.finished(event.requestId, "error");
          const { t, errorMessage } = currentText();
          const message = errorMessage(event.message, t("composer.upload.failed"));
          if (attachmentUploads.get(event.requestId)) attachmentUploads.fail(event.requestId, message);
          else
            setConversationErrors((current) => ({
              ...current,
              [composerDraftKey(target)]: message,
            }));
        } else importSounds.cancel(event.requestId);
        if (!attachmentUploads.get(event.requestId))
          conversationRuntime(props).agent.discardAttachmentImport?.(event.requestId);
      } else {
        const target = resources.importTargetAgents.get(event.requestId);
        if (target) {
          if (event.attachments.length > 0) importSounds.finished(event.requestId, "success");
          else importSounds.cancel(event.requestId);
          void addAttachments(event.attachments, target).finally(() => {
            resources.importTargetAgents.delete(event.requestId);
            attachmentUploads.remove(event.requestId);
            syncAttachmentImports();
          });
        } else {
          importSounds.cancel(event.requestId);
          syncAttachmentImports();
          for (const attachment of event.attachments) {
            void conversationRuntime(props).agent.discardDraftAttachment(attachment.id, event.serverId);
          }
        }
      }
    });
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        event.target instanceof Element &&
        event.target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
      )
        return;
      if (browserExpandedOpen() && !props.globalOverlayOpen) {
        event.preventDefault();
        setActiveRightPanel("browser");
        return;
      }
      if (sidePanelMaximized()) {
        event.preventDefault();
        hideBrowserPanel();
        return;
      }
      if (threadSearchOpen() && sideThreadOpen()) {
        event.preventDefault();
        threadSearch.closeChatSearch();
        return;
      }
      if (chatSearchOpen() && !sideThreadOpen()) {
        event.preventDefault();
        closeChatSearch();
        return;
      }
      if (currentEditingDeliveryId() && !sideThreadOpen()) {
        void cancelQueuedMessageEdit();
        return;
      }
      setOpenReactionMessageId(null);
      setExpandedEmojiMessageId(null);
      hideBrowserPanel();
    };
    const closeActiveRemoteBrowserTab = (event: KeyboardEvent) => {
      if (
        props.server?.kind !== "remote" ||
        !screenOpen() ||
        props.browserVisibilitySuspended ||
        event.key.toLowerCase() !== "w" ||
        (!event.ctrlKey && !event.metaKey) ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      const tab = activeBrowserTab();
      if (!tab) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void closeBrowserTab(tab.id);
    };
    const closeMessageMenus = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest(".message-actions, .reaction-picker")) return;
      setOpenReactionMessageId(null);
      setExpandedEmojiMessageId(null);
    };
    const keyboardTarget = conversationPanel?.ownerDocument ?? document;
    const keyboardWindow = keyboardTarget.defaultView ?? window;
    const whenVisible = (handler: (event: KeyboardEvent) => void) => (event: KeyboardEvent) => {
      if (props.workspaceCovered) return;
      handler(event);
    };
    const escapeListener = whenVisible(closeOnEscape);
    const chatSearchListener = whenVisible(handleChatSearchShortcut);
    const threadListener = whenVisible(handleThreadShortcut);
    keyboardTarget.addEventListener("keydown", threadListener);
    keyboardTarget.addEventListener("keydown", escapeListener);
    keyboardWindow.addEventListener("keydown", closeActiveRemoteBrowserTab);
    keyboardTarget.addEventListener("keydown", chatSearchListener);
    window.addEventListener("pointerdown", closeMessageMenus);
    const readerInput = scrollElement;
    const endReaderDrag = () => {
      readerDragging = false;
    };
    readerInput?.addEventListener("wheel", readerWheel, { passive: true });
    readerInput?.addEventListener("touchmove", readerTouchMove, { passive: true });
    readerInput?.addEventListener("touchend", readerTouchEnd);
    readerInput?.addEventListener("touchcancel", readerTouchEnd);
    readerInput?.addEventListener("pointerdown", readerPointerDown);
    readerInput?.addEventListener("focusin", readerFocusIn);
    const stopWatchingMedia = readerInput ? watchReaderMediaPlay(readerInput, readerMediaPlay) : undefined;
    keyboardTarget.addEventListener("keydown", readerKeyDown);
    keyboardWindow.addEventListener("pointerup", endReaderDrag);
    keyboardWindow.addEventListener("pointercancel", endReaderDrag);
    let viewportHeight = scrollElement?.clientHeight ?? 0;
    let viewportWidth = scrollElement?.clientWidth ?? 0;
    scrollResizeObserver = new ResizeObserver(() => {
      if (isChatOpening) {
        if (scrollElement && stickToLatest) followConversationBottom(scrollElement);
        else if (scrollElement && unreadOpening.holding) scrollToUnreadDivider(scrollElement);
        return;
      }
      updateVirtualScrollMargin();
      const viewportWidthChanged = scrollElement !== undefined && scrollElement.clientWidth !== viewportWidth;
      viewportWidth = scrollElement?.clientWidth ?? 0;
      const viewportGrowth = scrollElement ? scrollElement.clientHeight - viewportHeight : 0;
      viewportHeight = scrollElement?.clientHeight ?? 0;
      if (!scrollElement) return;
      if (stickToLatest) {
        const readerAbove = readerAboveShrinkingContent(scrollElement);
        if (!readerAbove) pinConversationBottom(scrollElement);
      } else {
        // Scrolled up: hold the top row steady when content above the viewport changes height,
        // without fighting composer growth/shrink (which only changes the bottom viewport edge).
        if (viewportGrowth === 0 && !viewportWidthChanged) holdScrollAnchor(scrollElement);
        else noteScrollAnchor();
        // Fork (docs/fork/FEATURES.md #165): nor does a row that draws around where the reader stopped.
        holdReadingPosition(scrollElement);
        const maxScrollTop = Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight);
        const contentGrew = maxScrollTop > lastMaxScrollTop;
        lastMaxScrollTop = maxScrollTop;
        if (unreadOpening.holding) {
          if (unreadOpening.settled && contentGrew && props.activeTurnId) {
            setStickToLatest(true);
            pinConversationBottom(scrollElement);
          } else scrollToUnreadDivider(scrollElement);
        }
      }
      updateScrollFade();
      updateUnreadDividerVisibility();
      noteScrollAnchor();
    });
    if (scrollElement) scrollResizeObserver.observe(scrollElement);
    if (virtualRoot) scrollResizeObserver.observe(virtualRoot);
    if (agentActivitySlot) scrollResizeObserver.observe(agentActivitySlot);
    if (requiredInteractionElement) scrollResizeObserver.observe(requiredInteractionElement);
    requestAnimationFrame(() => {
      if (!scrollElement) return;
      updateVirtualScrollMargin();
      if (stickToLatest) followConversationBottom(scrollElement);
      updateScrollFade(scrollElement);
      updateUnreadDividerVisibility();
    });
    return () => {
      scrollResizeObserver?.disconnect();
      scrollResizeObserver = undefined;
      unsubscribeImport();
      importSounds.dispose();
      keyboardTarget.removeEventListener("keydown", escapeListener);
      keyboardWindow.removeEventListener("keydown", closeActiveRemoteBrowserTab);
      keyboardTarget.removeEventListener("keydown", chatSearchListener);
      keyboardTarget.removeEventListener("keydown", threadListener);
      window.removeEventListener("pointerdown", closeMessageMenus);
      readerInput?.removeEventListener("wheel", readerWheel);
      readerInput?.removeEventListener("touchmove", readerTouchMove);
      readerInput?.removeEventListener("touchend", readerTouchEnd);
      readerInput?.removeEventListener("touchcancel", readerTouchEnd);
      readerInput?.removeEventListener("pointerdown", readerPointerDown);
      readerInput?.removeEventListener("focusin", readerFocusIn);
      stopWatchingMedia?.();
      keyboardTarget.removeEventListener("keydown", readerKeyDown);
      keyboardWindow.removeEventListener("pointerup", endReaderDrag);
      keyboardWindow.removeEventListener("pointercancel", endReaderDrag);
    };
  });

  createEffect(
    () => ({
      request: props.messageFocusRequest,
      agentId: props.agent?.id ?? channel?.id,
      loaded: props.loaded,
      messageIds: props.messageFocusRequest ? props.messages.map((message) => message.id).join("\u0000") : "",
      index: props.messageFocusRequest ? timelineIndexById().get(props.messageFocusRequest.messageId) : undefined,
    }),
    ({ request, agentId, loaded }) => {
      if (!request || request.agentId !== agentId || !loaded || handledMessageFocusRequests.has(request)) return;
      const focus = (frame: number) =>
        requestAnimationFrame(() => {
          if (handledMessageFocusRequests.has(request)) return;
          const messageId = CSS.escape(request.messageId);
          const rowIndex = untrack(timelineIndexById).get(request.messageId);
          const target =
            scrollElement?.querySelector<HTMLElement>(
              `[data-chat-search-message="${messageId}"], [data-chat-search-group~="${messageId}"]`,
            ) ??
            (rowIndex === undefined
              ? null
              : scrollElement?.querySelector<HTMLElement>(`.virtual-chat-row[data-index="${rowIndex}"]`));
          if (!target) {
            if (rowIndex === undefined) return;
            if (frame >= MESSAGE_FOCUS_ROW_FRAMES) {
              handledMessageFocusRequests.add(request);
              return;
            }
            scrollNearRow(rowIndex); // Fork: near the row, not onto it
            focus(frame + 1);
            return;
          }
          handledMessageFocusRequests.add(request);
          unreadOpening = { ...unreadOpening, pending: false, holding: false };
          noteScroll("message-focus", { messageId: request.messageId });
          stickToLatest = false;
          if (latestScrollFrame !== undefined) cancelAnimationFrame(latestScrollFrame);
          latestScrollFrame = undefined;
          updateVirtualScrollMargin();
          target.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
          updateScrollFade();
          updateUnreadDividerVisibility();
          requestAnimationFrame(() => {
            if (stickToLatest || !target.isConnected) return;
            target.scrollIntoView({ behavior: "auto", block: "center", inline: "nearest" });
            updateScrollFade();
          });
        });
      focus(0);
    },
  );

  function quoteSelection(messageId: string, text: string) {
    const quoted = limitedQuoteText(text);
    const thread = previewSideThread(messageId);
    if (thread) {
      const quote = serializeChatTagReference("quote", quoted, messageId);
      addToSideDraft(thread, (draft) => `${draft}${draft && !/\s$/u.test(draft) ? " " : ""}${quote} `);
      return;
    }
    setQuoteRequest((current) => ({ id: (current?.id ?? 0) + 1, messageId, text: quoted }));
  }

  function quotesShownPreview(quoteId: string): boolean {
    const target = fileQuoteTarget(quoteId);
    return target !== null && fileQuoteId({ ...target, lines: undefined }) === previewQuoteId();
  }

  function previewSideThread(quoteId?: string): PreviewThreadTarget | undefined {
    if (quoteId !== undefined && !quotesShownPreview(quoteId)) return undefined;
    if (!filePreviewOpen()) return undefined;
    const id = sidebarFilePreview()?.threadId;
    const draftKey = id && sideThreadIds().includes(id) ? threadComposer.sideDraftKey(id) : undefined;
    if (id && draftKey) return { panelThreadId: id, draftKey };
    const openDraftKey = threadComposer.openDraftKey();
    return openDraftKey ? { draftKey: openDraftKey } : undefined;
  }

  function addToSideDraft(thread: PreviewThreadTarget, update: (draft: string) => string) {
    threadComposer.setText(thread.draftKey, update(threadComposer.draft(thread.draftKey).text));
    if (thread.panelThreadId) openPanelThread(thread.panelThreadId);
    flush();
    requestDraftFocus(thread.draftKey);
  }

  function addPreviewPageText(text: string) {
    const thread = previewSideThread();
    if (thread) addToSideDraft(thread, (draft) => draftWithPageText(draft, text));
    else addPageText(text);
  }

  function setPreviewPageContext(attachmentId: string, text: string) {
    const hasAttachment = (message: { attachments?: readonly { id: string }[] | undefined }) =>
      message.attachments?.some((file) => file.id === attachmentId) === true;
    const thread = previewSideThread();
    const threadConversation = thread?.panelThreadId
      ? props.threads?.side.thread(thread.panelThreadId)?.conversation
      : props.threads?.conversation;
    const message = thread && threadConversation?.messages.find(hasAttachment);
    if (!thread || (!message && !thread.panelThreadId)) {
      const mainMessage = props.messages.find(hasAttachment);
      if (mainMessage) setPageContext(mainMessage, text);
      return;
    }
    const next = message && draftWithPageContext(threadComposer.draft(thread.draftKey).text, message.id, text);
    if (next !== undefined) threadComposer.setText(thread.draftKey, next);
  }

  async function sendMessageSelection(messageId: string, body: string): Promise<boolean> {
    const thread = previewSideThread(messageId);
    if (thread && !thread.panelThreadId && props.threads) return props.threads.onSend(body, [], null);
    const side = thread?.panelThreadId ? props.threads?.side.thread(thread.panelThreadId) : undefined;
    if (!thread?.panelThreadId || !side) return sendSelectionInstruction(messageId, body);
    const sent = await side.onSend(body, [], null);
    if (sent) openPanelThread(thread.panelThreadId);
    return sent;
  }

  const taggableBrowserTabs = createMemo(() =>
    props.channel ? [] : browserTabs().filter((tab) => tab.ownerAgentId === props.agent?.id),
  );
  const taggableThreads = createMemo(() =>
    props.channel
      ? []
      : (props.threads?.tasks ?? [])
          .filter((task) => task.closedAt === null)
          .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
  );

  const taggableSections = createMemo(() => (props.channel ? [] : (props.mentionSections ?? [])));

  function openTaggedReference(kind: "tab" | "thread" | "dashboard", id: string) {
    if (kind === "dashboard") {
      props.onOpenDashboardPage?.(id, null);
      return;
    }
    if (kind === "tab") {
      if (!browserTabs().some((tab) => tab.id === id)) return;
      if (props.activeBrowserTabId !== id) activateBrowserTab(id);
      setActiveRightPanel("browser-expanded");
      return;
    }
    if (!taggableThreads().some((task) => task.id === id)) return;
    if (sideThreadIds().includes(id)) openPanelThread(id);
    else moveThreadToPanel(id);
  }

  const [quotedMessageId, setQuotedMessageId] = createSignal<string | null>(null);

  function openQuote(messageId: string, text: string) {
    stopRevealingFileQuote();
    const file = fileQuoteTarget(messageId);
    if (file) {
      const shown = filePreviewOpen() && previewQuoteId() === fileQuoteId({ ...file, lines: undefined });
      if (shown || openQuotedFile(file)) revealFileQuote(document, file, text);
      return;
    }
    setQuotedMessageId(messageId);
    flush();
    if (showQuotedText(messageId, text)) setQuotedMessageId(null);
    else void revealQuote(messageId, text);
  }

  function openQuotedFile(file: FileQuoteTarget): boolean {
    if (file.source !== "attachment") {
      if (file.source === "shared") openSharedFile(file.path);
      else
        openWorkspaceFile(
          file.path,
          undefined,
          props.channel ? workspaceAgentOfPath(props.agents, file.path) : undefined,
        );
      return true;
    }
    const attachment = props.messages
      .flatMap((message) => message.attachments ?? [])
      .find((candidate) => candidate.id === file.attachmentId);
    if (!attachment) {
      setScopedComposerError(currentText().t("attachment.error.preview", { name: file.name }));
      return false;
    }
    void previewAttachment(attachment);
    return true;
  }

  async function revealQuote(messageId: string, text: string) {
    const agentId = props.agent?.id;
    const row = await replyJump.reveal(messageId, undefined, agentId);
    if (row && props.agent?.id === agentId) showQuotedText(messageId, text);
    setQuotedMessageId((current) => (current === messageId ? null : current));
  }

  function showQuotedText(messageId: string, text: string): boolean {
    const blocks = scrollElement ? messageTextBlocks(scrollElement, messageId) : [];
    const firstBlock = blocks[0];
    if (!firstBlock) return false;
    noteScroll("quote", { messageId });
    stickToLatest = false;
    unreadOpening.holding = false;
    const range = highlightQuotedText(blocks, text);
    (range?.startContainer.parentElement ?? firstBlock).scrollIntoView({
      behavior: "auto",
      block: "center",
      inline: "nearest",
    });
    updateScrollFade();
    updateUnreadDividerVisibility();
    return true;
  }

  createEffect(
    () => {
      const lastMessage = props.messages[props.messages.length - 1];
      return {
        agentId: props.agent?.id,
        serverId: props.server?.id ?? "local",
        activeTurnId: props.activeTurnId,
        queueSignature: props.queue?.deliveries.map((delivery) => `${delivery.id}:${delivery.status}`).join("|"),
        lastMessageBody: lastMessage?.body,
        lastMessageStatus: lastMessage?.status,
        deliverySignature: lastMessage?.exchange?.deliveries
          .map((delivery) => `${delivery.id}:${delivery.status}:${delivery.position}`)
          .join("|"),
        loaded: props.loaded,
        prompt: props.prompt,
        unreadCount: props.unreadCount,
      };
    },
    (next, previous) => {
      const { agentId, serverId, unreadCount } = next;
      currentUnreadCount = unreadCount;
      const conversationIdentity = `${serverId}:${agentId ?? ""}`;
      // Fork (perf F3): a streamed delta changes only the last message (its text, status or deliveries).
      // The resize observer already pins synchronously when that changes height, so a delta only
      // schedules one coalesced frame to refresh scroll fades and unread divider state.
      if (
        previous !== undefined &&
        conversationIdentity === lastConversationIdentity &&
        onlyLastMessageChanged(previous, next)
      ) {
        if (latestScrollFrame !== undefined) return;
        latestScrollFrame = requestAnimationFrame(() => {
          latestScrollFrame = undefined;
          if (!scrollElement) return;
          if (stickToLatest) pinConversationBottom(scrollElement);
          updateScrollFade(scrollElement);
          updateUnreadDividerVisibility();
        });
        return;
      }
      if (conversationIdentity !== lastConversationIdentity) {
        if (lastConversationIdentity !== undefined) closeChatSearch(false);
        lastConversationIdentity = conversationIdentity;
        // Fork (docs/fork/FEATURES.md #165): a chat left higher up opens where the reader stopped.
        startReadingPositionRestore();
        if (restoringReading) leaveLatest();
        else setStickToLatest(true);
        beginOpening(conversationIdentity);
      }
      if (latestScrollFrame !== undefined) cancelAnimationFrame(latestScrollFrame);
      latestScrollFrame = undefined;
      // While the chat opens, `beginOpening` snaps to the latest once loaded and `endOpening` refreshes
      // fades and unread state; skipping synchronous layout reads here avoids forcing layout during click.
      if (isChatOpening) return;
      // Fork (docs/fork/FEATURES.md #144): unread messages open at the NEW line, unless the agent works.
      const opensAtLatest = unreadCount === 0 || Boolean(untrack(() => props.activeTurnId));
      if (stickToLatest && opensAtLatest && scrollElement) {
        updateVirtualScrollMargin();
        pinConversationBottom(scrollElement);
      }
      latestScrollFrame = requestAnimationFrame(() => {
        latestScrollFrame = undefined;
        if (!scrollElement) return;
        updateVirtualScrollMargin();
        if (stickToLatest) pinConversationBottom(scrollElement);
        updateScrollFade(scrollElement);
        updateUnreadDividerVisibility();
      });
    },
  );

  let drawnRows: { identity: string; live: boolean; drawn: ReadonlyMap<VirtualItem["key"], number> } | undefined;
  createEffect(
    () => ({
      identity: `${props.server?.id ?? "local"}:${conversationOwnerId(props) ?? ""}`,
      loaded: props.loaded,
      live: !props.discontinuous,
      rows: timelineMessages(),
      drawn: timelineIndexById(),
    }),
    ({ identity, loaded, live, rows, drawn }) => noteDrawnRows(identity, loaded, live, rows, drawn),
  );
  function noteDrawnRows(
    identity: string,
    loaded: boolean,
    live: boolean,
    rows: readonly AgentMessage[],
    drawn: ReadonlyMap<VirtualItem["key"], number>,
  ): void {
    const before = drawnRows;
    if (before?.drawn === drawn && before.identity === identity && loaded) return;
    drawnRows = loaded ? { identity, live, drawn } : undefined;
    if (before?.identity !== identity || !before.live || !live) return;
    if (!stickToLatest || readerLeftLatest || unreadOpening.holding) return;
    const answer = newAnswerAtEnd(rows, before.drawn, (row) => untrack(handedOverRowKeys).get(row.id) ?? row.id);
    if (answer) showAnswerStart(answer.id);
  }
  /**
   * Fork (docs/fork/FEATURES.md, "Hyper-smooth chat updates"): the bottom pin runs in the layout that
   * draws a new reply, which can come before the effect above sees the reply. Look for it here too, so
   * the reply is placed in that same layout.
   */
  function noteNewAnswerBeforePin(): void {
    if (!drawnRows) return;
    noteDrawnRows(
      `${props.server?.id ?? "local"}:${conversationOwnerId(props) ?? ""}`,
      props.loaded,
      !props.discontinuous,
      untrack(timelineMessages),
      untrack(timelineIndexById),
    );
  }
  function showAnswerStart(messageId: string): void {
    answerStart.show(messageId);
  }
  /**
   * Fork (docs/fork/FEATURES.md #144): a chat that opens stays hidden until the rows in view keep their
   * place for a few frames (diagrams drawn, images loaded) or a short time passed, at its latest or its
   * NEW line, then fades in once. Before, the first frames showed every step: the latest rows, the NEW
   * line, rows that grew, and the latest again.
   */
  function beginOpening(identity: string): void {
    if (openingFrame !== undefined) cancelAnimationFrame(openingFrame);
    isChatOpening = true;
    setChatOpening(true);
    setChatOpenedInstantly(false);
    const started = performance.now();
    openingStartedAt = started;
    let loadedAt: number | undefined;
    let lastLook = "";
    let still = 0;
    readingOpenedLook = undefined;
    const step = () => {
      openingFrame = undefined;
      if (lastConversationIdentity !== identity) return;
      const now = performance.now();
      const element = scrollElement;
      // Fork (docs/fork/FEATURES.md #165): a working chat also waits for its queue and waits, which load
      // after the click: a queue panel that came after the fade-in pushed the latest rows up.
      const justLoaded =
        loadedAt === undefined && props.loaded && !(waitsForChatExtras() && now - started < OPENING_EXTRAS_HOLD_MS);
      if (justLoaded) {
        loadedAt = now;
        // Fork (docs/fork/FEATURES.md #165): the look of the remembered place drawn in the click's task.
        if (restoringReading && readingOpenedLook !== undefined) lastLook = readingOpenedLook;
      }
      readingOpenedLook = undefined;
      if (element && loadedAt !== undefined) {
        if (justLoaded) updateVirtualScrollMargin();
        let placed = true;
        if (stickToLatest) followConversationBottom(element);
        else if (restoringReading) placed = placeReadingPosition(element);
        const rowsReady =
          placed &&
          (untrack(timelineMessages).length === 0 || (virtualRoot?.children.length ?? 0) > 0) &&
          (!unreadOpening.holding || unreadOpening.settled);
        const look = rowsReady ? chatOpeningLook(element, virtualRoot?.children) : undefined;
        still = look !== undefined && look === lastLook ? still + 1 : 0;
        lastLook = look ?? "";
      }
      const settled = loadedAt !== undefined && still >= OPENING_STILL_FRAMES;
      const holdMs = restoringReading ? READING_POSITION_HOLD_MS : OPENING_HOLD_MS;
      const waited = loadedAt === undefined ? now - started > OPENING_LOAD_HOLD_MS : now - loadedAt > holdMs;
      if (settled || waited) {
        // Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): rows that settled show at
        // once; only a chat that waited out its hold (something still loading) fades in.
        endOpening(settled ? "settled" : "waited", Math.round(now - started), settled);
        return;
      }
      openingFrame = requestAnimationFrame(step);
    };
    openingFrame = requestAnimationFrame(step);
  }
  function endOpening(how: string, ms: number, instantly = false): void {
    if (openingFrame !== undefined) cancelAnimationFrame(openingFrame);
    openingFrame = undefined;
    isChatOpening = false;
    setChatOpening(false);
    setChatOpenedInstantly(instantly);
    finishReadingPositionRestore();
    if (scrollElement) {
      lastScrollTop = scrollElement.scrollTop;
      updateScrollFade(scrollElement);
      updateUnreadDividerVisibility();
    }
    noteScrollAnchor();
    rememberReadingPosition();
    noteScroll("opened", { how, ms });
    settleStartup(); // Fork (docs/fork/FEATURES.md #164): the first chat is in; deferred start-up work may run.
  }
  onCleanup(() => {
    answerStart.dispose();
    bottomSlide.finish();
    if (openingFrame !== undefined) cancelAnimationFrame(openingFrame);
  });

  function scrollToUnreadDivider(element: HTMLDivElement): void {
    const divider = unreadMessagesDivider;
    if (!divider?.isConnected) return;
    const readRow = divider.closest(".virtual-chat-row")?.previousElementSibling;
    const viewTop = element.getBoundingClientRect().top - element.scrollTop;
    const dividerTop = divider.getBoundingClientRect().top - viewTop;
    const readTop = readRow instanceof HTMLElement ? readRow.getBoundingClientRect().top - viewTop : dividerTop;
    messageVirtualizer.scrollToOffset(Math.max(0, readTop, dividerTop - element.clientHeight / 3));
  }

  createEffect(
    () => {
      const boundaryId = unreadBoundaryMessageId();
      return {
        identity: `${props.server?.id ?? "local"}:${props.agent?.id ?? ""}`,
        loaded: props.loaded,
        boundaryId,
        boundaryIndex: boundaryId ? timelineIndexById().get(boundaryId) : undefined,
      };
    },
    ({ identity, loaded, boundaryId, boundaryIndex }) => {
      if (identity !== unreadOpening.identity) {
        unreadOpening = { identity, pending: true, boundaryId: undefined, holding: false, settled: false };
      }
      if (boundaryId !== unreadOpening.boundaryId) unreadOpening.holding = false;
      if (!unreadOpening.pending || !loaded) return;
      // Fork (docs/fork/FEATURES.md #165): the place where the reader stopped comes before the NEW line.
      if (restoringReading) {
        unreadOpening.pending = false;
        return;
      }
      unreadOpening.boundaryId ??= boundaryId;
      if (!boundaryId || boundaryId !== unreadOpening.boundaryId || readerLeftLatest) {
        unreadOpening.pending = false;
        return;
      }
      if (boundaryIndex === undefined) return;
      unreadOpening.pending = false;
      // Fork (docs/fork/FEATURES.md #144): a chat whose agent works opens at its latest output. It used to
      // open at the NEW line and then jump to the latest as soon as the reply grew (#5881): two positions in
      // the first second. The NEW line stays in the chat, above the latest.
      if (untrack(() => props.activeTurnId)) {
        noteScroll("unread-opening-follows-work", { boundaryId, boundaryIndex });
        return;
      }
      unreadOpening.holding = true;
      noteScroll("unread-opening", { boundaryId, boundaryIndex });
      stickToLatest = false;
      if (latestScrollFrame !== undefined) cancelAnimationFrame(latestScrollFrame);
      latestScrollFrame = undefined;
      if (!unreadMessagesDivider?.isConnected) messageVirtualizer.scrollToIndex(boundaryIndex);
      const opening = unreadOpening;
      const openAtDivider = (settle: boolean) =>
        requestAnimationFrame(() => {
          if (unreadOpening !== opening || !opening.holding || !scrollElement) return;
          stickToLatest = false;
          scrollToUnreadDivider(scrollElement);
          updateScrollFade(scrollElement);
          updateUnreadDividerVisibility();
          if (settle) opening.settled = true;
          else openAtDivider(true);
        });
      openAtDivider(false);
    },
  );

  onCleanup(() => {
    stopRevealingFileQuote();
    clearQuotedTextHighlight();
    if (latestScrollFrame !== undefined) cancelAnimationFrame(latestScrollFrame);
  });

  createEffect(
    () => {
      const agent = props.agent;
      if (!agent) return null;
      const queued = agent.pendingRuntime;
      return {
        signature: [
          agent.id,
          agent.provider,
          agent.model,
          agent.reasoningEffort,
          queued?.provider,
          queued?.model,
          queued?.reasoningEffort,
          queued?.providerAccountId,
        ].join("\u0000"),
        provider: queued?.provider ?? agent.provider,
        model: queued?.model ?? agent.model,
        reasoningEffort: queued?.reasoningEffort ?? agent.reasoningEffort,
      };
    },
    (agent) => {
      if (!agent) return;
      const pendingSettings = resources.runtimeSettingsAttempts.get(
        untrack(() => agentConversationKey(props.server?.id ?? "local", props.agent?.id ?? "")),
      );
      const provider = agent.provider;
      if (
        pendingSettings?.pending &&
        (!isKnownAgentProvider(provider) ||
          !runtimeSettingsEqual(pendingSettings.settings, {
            provider,
            model: agent.model,
            reasoningEffort: agent.reasoningEffort,
          }))
      ) {
        setSettingsProvider(pendingSettings.settings.provider);
        setSettingsModel(pendingSettings.settings.model);
        setSettingsReasoning(pendingSettings.settings.reasoningEffort);
        return;
      }
      if (agent.signature === lastRuntimeSettingsSignature) return;
      lastRuntimeSettingsSignature = agent.signature;
      if (isKnownAgentProvider(provider)) setSettingsProvider(provider);
      setSettingsModel(agent.model);
      setSettingsReasoning(agent.reasoningEffort);
    },
  );

  function resetPanelsForAgent(agentId: string | undefined, panel: RightPanelMode | undefined): RightPanelMode {
    const previousAgentId = lastPanelAgentId;
    lastPanelAgentId = agentId;
    clearRoutineSettingsRequest();
    resources.filePreviewRequestGeneration += 1;
    const preview = untrack(sidebarFilePreview);
    if (preview && preview.ownerAgentId !== agentId) {
      setSidebarFilePreview(null);
      setRightPanels((current) => ({ ...current, [preview.ownerAgentId]: "none" }));
    }
    if (!previousAgentId || !agentId || (panel !== "settings" && panel !== "file-preview" && panel !== "files"))
      return panel ?? "none";
    setRightPanels((current) => ({ ...current, [agentId]: "none" }));
    return "none";
  }

  function keepSidePanelShown(agentId: string | undefined, panel: RightPanelMode): void {
    if (!agentId) return;
    if (untrack(sidePanelShown)) {
      if (panel === "none") showSidePanel(false);
    } else if (isSidePanelMode(panel)) setActiveRightPanel("none", agentId);
  }

  createEffect(
    () => {
      const agentId = conversationOwnerId(props);
      return { agentId, panel: agentId ? rightPanels()[agentId] : undefined, request: props.settingsRequest };
    },
    ({ agentId, panel, request }) => {
      const settingsRequested =
        request !== null && agentId === request.agentId && !handledSettingsRequests.has(request);
      if (agentId !== lastPanelAgentId) {
        const reset = resetPanelsForAgent(agentId, panel);
        if (!settingsRequested) keepSidePanelShown(agentId, reset);
        if (agentId && !channel && !settingsRequested && !usesTouchLayout())
          setComposerFocusRequest((value) => value + 1);
      } else if (panel === "none" || isSidePanelMode(panel)) setSidePanelShown(isSidePanelMode(panel));
      if (!request || !settingsRequested) return;
      handledSettingsRequests.add(request);
      if (request.routine) openRoutineSettings(request.routine);
      else setActiveRightPanel("settings", agentId);
    },
  );

  const browserCanDetach = () =>
    !props.runtime && (props.server?.kind !== "remote" || serverSupportsCapability(props.server, "browser-view"));
  let requestedBrowserTab: string | null = null;
  let answeredForeignTabs = new Set<string>();
  const [yieldedBrowserTab, setYieldedBrowserTab] = createSignal<string | null>(null);
  createEffect(
    () => ({
      agentId: props.agent?.id,
      activeTab: activeBrowserTab(),
      screenOpen: screenOpen() || browserWindowShown(),
      activeBrowserTabId: props.activeBrowserTabId,
      onActivateBrowserTab: activateBrowserTab,
      suspended: props.browserVisibilitySuspended,
      browserDisabled: untrack(() => props.browserEnabled === false),
      selectsLocally: props.runtime !== undefined,
    }),
    ({
      agentId,
      activeTab,
      screenOpen,
      activeBrowserTabId,
      onActivateBrowserTab,
      suspended,
      browserDisabled,
      selectsLocally,
    }) => {
      if (browserDisabled || suspended) {
        requestedBrowserTab = null;
        answeredForeignTabs = new Set();
        setYieldedBrowserTab(null);
        return;
      }
      setBrowserAddress(activeTab?.url ?? "https://www.google.com");
      const wanted = screenOpen && activeTab ? `${agentId ?? ""}\n${activeTab.id}` : null;
      if (wanted !== requestedBrowserTab) answeredForeignTabs = new Set();
      requestedBrowserTab = wanted;
      if (!activeTab || !wanted || activeTab.id === activeBrowserTabId) {
        setYieldedBrowserTab(null);
        return;
      }
      const foreignTab = activeBrowserTabId ?? "";
      if (!selectsLocally && answeredForeignTabs.has(foreignTab)) {
        setYieldedBrowserTab(foreignTab);
        return;
      }
      answeredForeignTabs.add(foreignTab);
      setYieldedBrowserTab(null);
      onActivateBrowserTab(activeTab.id);
    },
  );

  const browserPageVisible = () =>
    Boolean(shownBrowserSurface()) &&
    !props.browserVisibilitySuspended &&
    !props.globalOverlayOpen &&
    !dialogShown() &&
    !props.remoteDesktopVisible;
  createEffect(
    () =>
      props.browserEnabled !== false &&
      browserExpandedOpen() &&
      browserPageVisible() &&
      !props.runtime &&
      props.server?.kind === "local",
    (shown) => (shown ? holdNativeBrowserPage() : undefined),
  );
  createEffect(
    () => ({
      agentId: props.agent?.id,
      browserEnabled: props.browserEnabled !== false,
      surface: shownBrowserSurface(),
      visible: browserPageVisible(),
      sidePanelPage: !browserExpandedOpen() && !props.runtime && props.server?.kind === "local",
    }),
    ({ agentId, browserEnabled, visible, surface, sidePanelPage }) => {
      const generation = ++browserVisibilityGeneration;
      if (browserVisibilityFrame !== undefined) cancelAnimationFrame(browserVisibilityFrame);
      browserResizeObserver?.disconnect();
      browserResizeObserver = undefined;
      browserBoundsListeners?.abort();
      browserBoundsListeners = undefined;
      if (browserBoundsFrame !== undefined) cancelAnimationFrame(browserBoundsFrame);
      browserBoundsFrame = undefined;
      if (!browserEnabled) return;
      if (!visible) {
        void conversationRuntime(props).browser.setVisible({ visible: false, target: "main" });
        return;
      }
      const pageInset = sidePanelPage ? reserveNativeBrowserPageInset() : undefined;
      browserVisibilityFrame = requestAnimationFrame(() => {
        browserVisibilityFrame = undefined;
        if (
          generation !== browserVisibilityGeneration ||
          props.agent?.id !== agentId ||
          shownBrowserSurface() !== surface ||
          !surface?.isConnected
        ) {
          return;
        }
        const syncBounds = () => {
          if (
            generation !== browserVisibilityGeneration ||
            props.agent?.id !== agentId ||
            shownBrowserSurface() !== surface ||
            !surface?.isConnected
          ) {
            return;
          }
          const bounds = surface.getBoundingClientRect();
          pageInset?.update(Math.max(0, window.innerWidth - bounds.x));
          void conversationRuntime(props).browser.setVisible({
            visible: true,
            target: "main",
            bounds: {
              x: bounds.x,
              y: bounds.y,
              width: bounds.width,
              height: bounds.height,
            },
          });
        };
        syncBounds();
        const scheduleBoundsSync = () => {
          if (browserBoundsFrame !== undefined) cancelAnimationFrame(browserBoundsFrame);
          browserBoundsFrame = requestAnimationFrame(() => {
            browserBoundsFrame = undefined;
            syncBounds();
          });
        };
        browserResizeObserver = new ResizeObserver(scheduleBoundsSync);
        browserResizeObserver.observe(surface);
        if (conversationPanel) browserResizeObserver.observe(conversationPanel);
        browserBoundsListeners = new AbortController();
        const { signal } = browserBoundsListeners;
        window.addEventListener("resize", scheduleBoundsSync, { signal });
        conversationPanel?.addEventListener(
          "transitionend",
          (event) => {
            if (event.target === event.currentTarget) scheduleBoundsSync();
          },
          { signal },
        );
      });
      return () => pageInset?.release();
    },
  );

  createEffect(
    () => ({ agentId: props.agent?.id, open: browserPipOpen(), browserEnabled: props.browserEnabled !== false }),
    ({ open, browserEnabled }) => {
      if (!browserEnabled) return;
      if (!open) {
        void conversationRuntime(props).browser.closePictureInPicture();
        return;
      }
      void conversationRuntime(props)
        .browser.openPictureInPicture(untrack(browserPipBounds) ?? undefined)
        .then(saveBrowserPipBounds);
    },
  );

  const removeBrowserPictureInPictureListener = conversationRuntime(props).browser.onPictureInPictureEvent((event) => {
    if (event.type === "bounds-changed") {
      saveBrowserPipBounds(event.bounds);
      return;
    }
    setActiveRightPanel(event.type === "dock" ? "browser-expanded" : "none");
  });

  let browserWindowRequested = false;
  const browserWindowState = (): "closed" | "open" | "unavailable" => {
    if (!browserWindowShown()) return "closed";
    return browserCanDetach() ? "open" : "unavailable";
  };
  createEffect(browserWindowState, (state) => {
    const runtime = conversationRuntime(props);
    if (state === "unavailable") {
      setBrowserWindowOpen(false);
      return;
    }
    if (state === "closed") {
      if (!browserWindowRequested) return;
      browserWindowRequested = false;
      void runtime.browser.closeWindow();
      return;
    }
    if (browserWindowRequested) return;
    browserWindowRequested = true;
    runtime.browser
      .openWindow(untrack(browserWindowBounds) ?? undefined)
      .then(saveBrowserWindowBounds)
      .catch((error: unknown) => {
        setBrowserWindowOpen(false);
        setScopedComposerError(currentText().t("browser.window.openFailed"), undefined, error);
      });
  });

  const removeBrowserWindowListener = conversationRuntime(props).browser.onWindowEvent((event) => {
    if (event.type === "dock") reattachBrowserWindow();
  });

  onCleanup(() => {
    browserVisibilityGeneration += 1;
    if (browserVisibilityFrame !== undefined) cancelAnimationFrame(browserVisibilityFrame);
    if (browserBoundsFrame !== undefined) cancelAnimationFrame(browserBoundsFrame);
    browserResizeObserver?.disconnect();
    browserBoundsListeners?.abort();
    removeBrowserPictureInPictureListener();
    removeBrowserWindowListener();
    if (props.browserEnabled !== false) {
      void conversationRuntime(props).browser.setVisible({ visible: false, target: "main" });
      void conversationRuntime(props).browser.closePictureInPicture();
    }
  });

  async function openExternalMessageUrl(url: string, options: { ownBrowser?: boolean; fromThread?: boolean } = {}) {
    const target = currentTarget();
    const runtime = conversationRuntime(props);
    try {
      if (
        !options.ownBrowser &&
        props.openLinksInBrowser &&
        props.server?.kind !== "remote" &&
        props.browserEnabled !== false &&
        builtInBrowserPage(url) &&
        (await openBrowserAddress(url, true))
      ) {
        setActiveRightPanel("browser");
        return;
      }
      if (target && runtime.agent.openMessageLink) {
        const page = await runtime.agent.openMessageLink({ agentId: target.agentId, url }, target.serverId);
        if (page) setMessageLinkRelay({ url, target, page });
      } else await runtime.openUrl(url);
    } catch (error) {
      const message = currentText().t("composer.error.openLink");
      if (options.fromThread) actionToast.error(message);
      else setScopedComposerError(message, target, error);
    }
  }

  async function openMessageLinkRelay(): Promise<void> {
    const relay = messageLinkRelay();
    if (!relay) throw new Error(currentText().t("error.mcp.relayEnded"));
    await conversationRuntime(props).openUrl(relay.url);
  }

  async function pasteMessageLinkRelay(address: string): Promise<void> {
    const relay = messageLinkRelay();
    const paste = conversationRuntime(props).agent.pasteMessageLink;
    if (!relay || !paste) throw new Error(currentText().t("error.mcp.relayEnded"));
    await paste({ url: relay.url, address }, relay.target.serverId);
    if (messageLinkRelay() === relay) setMessageLinkRelay(null);
  }

  function cancelMessageLinkRelay(): void {
    const relay = messageLinkRelay();
    setMessageLinkRelay(null);
    const cancel = conversationRuntime(props).agent.cancelMessageLink;
    if (relay && cancel) void cancel({ url: relay.url }, relay.target.serverId).catch(() => undefined);
  }

  function dismissCurrentChatErrors(): void {
    const target = currentTarget();
    if (!target) return;
    clearChatErrors(target);
  }

  const currentChatConversationKey = createMemo(() => {
    const target = currentTarget();
    return target ? composerDraftKey(target) : null;
  });

  const setConversationPanelElement = (element: HTMLElement) => {
    conversationPanel = element;
  };
  const conversationPanelElement = () => conversationPanel;
  const setScrollElement = (element: HTMLDivElement) => {
    scrollElement = element;
    scrollFades.adopt(element);
    if (!isChatOpening) updateVirtualScrollMargin();
  };
  function setStickToLatest(value: boolean) {
    if (!value) {
      noteScroll("set-leave-latest", { caller: new Error().stack?.split("\n").slice(2, 5).join(" | ") });
      leaveLatest();
      return;
    }
    stickToLatest = true;
    readerLeftLatest = false;
    unreadOpening.holding = false;
  }
  // Fork (docs/fork/FEATURES.md #109): why the chat left the latest message or jumped (chat-scroll-log.ts).
  function noteScroll(reason: string, extra: Partial<ChatScrollNote> = {}, readsLayout = true): void {
    untrack(() => {
      const rows = timelineMessages();
      noteChatScroll(reason, {
        agentId: conversationOwnerId(props) ?? null,
        stickToLatest,
        rows: rows.length,
        firstRow: rows[0]?.id,
        lastRow: rows.at(-1)?.id,
        ...(readsLayout ? chatScrollState(scrollElement) : {}),
        ...extra,
      });
    });
  }
  function leaveLatest() {
    readerLeftLatest = true;
    stopFollowingLatest();
  }
  function stopFollowingLatest() {
    stickToLatest = false;
    bottomSlide.finish();
    unreadOpening.holding = false;
    if (latestScrollFrame !== undefined) cancelAnimationFrame(latestScrollFrame);
    latestScrollFrame = undefined;
  }
  function readerFocusIn() {
    if (readerDragging || !scrollElement) return;
    if (scrollElement.scrollTop < lastScrollTop) {
      if (stickToLatest) noteScroll("focus-in", { lastScrollTop: Math.round(lastScrollTop) });
      stopFollowingLatest();
      updateScrollFade(scrollElement);
    } else if (scrollElement.scrollTop > lastScrollTop) unreadOpening.holding = false;
  }
  function readerAboveShrinkingContent(element: HTMLDivElement): boolean {
    const maxScrollTop = maxScrollTopOf(element);
    const previousMaxScrollTop = lastMaxScrollTop;
    lastMaxScrollTop = maxScrollTop;
    return (
      maxScrollTop < previousMaxScrollTop &&
      maxScrollTop - element.scrollTop > 1 &&
      previousMaxScrollTop - element.scrollTop > 80
    );
  }
  function frameHasReaderInput(element: HTMLElement): boolean {
    const focused = element.ownerDocument.activeElement;
    return (
      element.querySelector("iframe:hover") !== null ||
      (focused instanceof HTMLIFrameElement && element.contains(focused))
    );
  }
  function readerScrolledUpInFrame(element: HTMLElement): boolean {
    const aboveEnd = element.scrollHeight - element.scrollTop - element.clientHeight > 1;
    return stickToLatest && aboveEnd && frameHasReaderInput(element);
  }
  function readerReachedEndInFrame(element: HTMLElement): boolean {
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= 1;
    return readerLeftLatest && atEnd && frameHasReaderInput(element);
  }
  const followReaderScroll = (element: HTMLElement) => {
    const moved = element.scrollTop - lastScrollTop;
    const previousMaxScrollTop = lastMaxScrollTop;
    lastScrollTop = element.scrollTop;
    lastMaxScrollTop = maxScrollTopOf(element);
    const intent = readerIntent.current();
    // Fork (docs/fork/FEATURES.md #109, #115): a move up that the reader did not make, by more than a
    // screen, or by more than the latest's margin while the chat follows the latest (it then pulls the
    // view back down). `inputAge` says how long before it the reader's last wheel, key or touch was.
    if (!readerDragging && !intent && (moved < -element.clientHeight || (stickToLatest && moved < -LATEST_MARGIN_PX)))
      noteScroll("unprompted-move", {
        moved: Math.round(moved),
        readerLeftLatest,
        inputAge: readerIntent.age(),
        maxShrunk: Math.round(previousMaxScrollTop - lastMaxScrollTop),
      });
    if (moved < 0 && (readerDragging || intent?.up === true || readerScrolledUpInFrame(element))) {
      if (stickToLatest) noteScroll("reader-up", { moved: Math.round(moved), dragging: readerDragging });
      leaveLatest();
    } else if (moved > 0 && (readerDragging || intent?.up === false || readerReachedEndInFrame(element))) {
      readerLeftLatest = false;
      unreadOpening.holding = false;
    }
    if (!readerLeftLatest && maxScrollTopOf(element) - element.scrollTop <= LATEST_MARGIN_PX) {
      stickToLatest = true;
    }
    if (element === scrollElement && !untrack(chatOpening)) {
      noteScrollAnchor();
      rememberReadingPosition();
    }
  };
  function noteReaderIntent(up: boolean) {
    readerIntent.note(up);
    bottomSlide.finish();
  }
  function readerWheel(event: WheelEvent) {
    if (event.ctrlKey || event.deltaY === 0 || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    noteReaderIntent(event.deltaY < 0);
  }
  function readerKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || sideThreadOpen()) return;
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    )
      return;
    // Fork (docs/fork/FEATURES.md, "vanishing-text"): End far above the latest goes there like the latest button:
    // the latest rows are drawn in this task and rise in. The browser's own End moved the view at once to rows
    // not drawn yet, so the chat showed its empty background until the page caught up.
    const element = scrollElement;
    if (
      event.key === "End" &&
      !(event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) &&
      element &&
      target instanceof Node &&
      element.contains(target) &&
      element.scrollHeight - element.clientHeight - element.scrollTop > element.clientHeight * 2
    ) {
      event.preventDefault();
      noteReaderIntent(false);
      void jumpToLatestMessage();
      return;
    }
    // Home far below the start: its rows are drawn in this task too (`jumpToStart`), not after the view got there.
    if (
      event.key === "Home" &&
      !(event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) &&
      element &&
      target instanceof Node &&
      element.contains(target)
    ) {
      noteReaderIntent(true);
      if (messageVirtualizer.jumpToStart()) event.preventDefault();
      return;
    }
    if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") noteReaderIntent(true);
    else if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === "End") noteReaderIntent(false);
    else if (event.key === " ") noteReaderIntent(event.shiftKey);
  }
  function readerTouchMove(event: TouchEvent) {
    const y = event.touches.length === 1 ? event.touches[0]?.clientY : undefined;
    if (y !== undefined && lastTouchY !== undefined && y !== lastTouchY) noteReaderIntent(y > lastTouchY);
    lastTouchY = y;
  }
  function readerTouchEnd() {
    lastTouchY = undefined;
  }
  // Fork (docs/fork/FEATURES.md #120, #121): a video or audio file the reader starts holds the view where it is.
  function readerMediaPlay(media: HTMLMediaElement) {
    if (stickToLatest) noteScroll(`${media.localName}-play`);
    leaveLatest();
    if (scrollElement) updateScrollFade(scrollElement);
  }
  function readerPointerDown(event: PointerEvent) {
    if (event.button === 0) {
      readerDragging = true;
    }
  }
  const setVirtualRootElement = (element: HTMLDivElement) => {
    virtualRoot = element;
    if (!isChatOpening) updateVirtualScrollMargin();
    scrollResizeObserver?.observe(element);
  };
  const setUnreadMessagesDividerElement = (element: HTMLDivElement) => {
    unreadMessagesDivider = element;
    // The scope outlives chat switches: drop the divider when its row goes, or it keeps the left chat's DOM alive.
    onCleanup(() => {
      if (unreadMessagesDivider === element) unreadMessagesDivider = undefined;
    });
  };
  let animatedUnreadBoundary: string | undefined;
  const unreadDividerArrives = (): boolean => {
    const boundary = untrack(
      () => `${props.server?.id ?? "local"}:${conversationOwnerId(props) ?? ""}:${unreadBoundaryMessageId() ?? ""}`,
    );
    if (boundary === animatedUnreadBoundary) return false;
    animatedUnreadBoundary = boundary;
    return true;
  };
  const setAgentActivitySlotElement = (element: HTMLDivElement) => {
    agentActivitySlot = element;
    scrollResizeObserver?.observe(element);
  };
  const setRequiredInteractionElement = (element: HTMLElement | undefined) => {
    if (requiredInteractionElement) scrollResizeObserver?.unobserve(requiredInteractionElement);
    requiredInteractionElement = element;
    if (element) scrollResizeObserver?.observe(element);
  };
  const setBrowserSurfaceElement = (element: HTMLDivElement | undefined) => {
    setBrowserSurface(element);
  };
  const setBrowserPaneSurfaceElement = (element: HTMLDivElement | undefined) => {
    setBrowserPaneSurface(element);
  };
  const releaseBrowserPaneSurface = (element: HTMLDivElement | undefined) => {
    if (element && untrack(browserPaneSurface) === element) setBrowserPaneSurface(undefined);
  };
  const setAttachmentPickerElement = (element: HTMLInputElement) => {
    attachmentPicker = element;
  };
  if (channel)
    createEffect(
      () => ({ view: channel.replyView(), serverId: props.server?.id ?? "local" }),
      ({ view, serverId }) => followDictatedChannelReply({ serverId, agentId: channel.id }, view),
    );
  const voiceConversationAvailable = () =>
    channel
      ? !props.runtime
      : !props.runtime ||
        props.runtime.geminiLive !== undefined ||
        (props.runtime.liveVoice !== undefined && codexLiveAccess(props.agentStatus.providers) !== "signIn");
  const voiceConversationOpen = () => {
    const ownerId = conversationOwnerId(props);
    return Boolean(ownerId && controller.voiceSessions.active(ownerId));
  };
  function toggleVoiceConversation() {
    const ownerId = conversationOwnerId(props);
    if (!ownerId) return;
    if (controller.voiceSessions.active(ownerId)) controller.voiceSessions.stop(ownerId);
    else if (voiceConversationAvailable()) controller.voiceSessions.start(ownerId);
  }
  function endVoiceConversation() {
    const ownerId = conversationOwnerId(props);
    if (ownerId) controller.voiceSessions.stop(ownerId);
  }
  createEffect(
    () => ({ ownerId: conversationOwnerId(props), voiceAgentId: controller.voiceSessions.activeAgentId() }),
    ({ ownerId, voiceAgentId }) => {
      if (ownerId && voiceAgentId && voiceAgentId !== ownerId)
        untrack(() => controller.voiceSessions.stop(voiceAgentId));
    },
  );
  onCleanup(() => controller.voiceSessions.release());
  const startVoiceConversation = (agentId: string) =>
    createVoiceConversation({
      agentId,
      serverId: props.server?.id ?? "local",
      voice: conversationRuntime(props).voice,
      agent: conversationRuntime(props).agent,
      hearsAudio: () => {
        if (actions.composerAnswersPrompt()) return false;
        const agent = props.agent?.id === agentId ? props.agent : props.agents.find((item) => item.id === agentId);
        return agent !== undefined && agentHearsAudio(agent, props.modelOptions);
      },
      submit: (draft, target, submittedSnapshot, voice) =>
        actions.submitMessage(draft, target, submittedSnapshot, voice),
      serverOnline: () => props.server?.kind !== "remote" || props.server.state === "online",
      progressUpdate: (message) => !channel && isProgressBubbleItemId(message.id, props.agent?.provider),
      keepsRecording: !channel,
      inChannel: Boolean(channel),
    });

  return {
    sideThreadOpen,
    threadSearch,
    threadSearchOpen,
    threadSearchQuery,
    threadSearchMatches,
    activeThreadSearchIndex,
    setThreadSearchQuery,
    setThreadScrollElement,
    threadSearchReveal,
    threadComposer,
    threadQueue,
    threadFocusRequest,
    besideFocusRequest,
    requestThreadFocus,
    branchThread,
    startNewThread,
    threadVoice,
    replyJump,
    messagePins,
    voiceConversationAvailable,
    voiceConversationOpen,
    toggleVoiceConversation,
    endVoiceConversation,
    startVoiceConversation,
    sideQuestionAvailable,
    sideQuestion,
    setSideQuestionDraft,
    openSideQuestion,
    askSideQuestion,
    conversationPanelElement,
    setAgentActivitySlotElement,
    setBrowserSurfaceElement,
    setBrowserPaneSurfaceElement,
    releaseBrowserPaneSurface,
    setChatSearchInputElement,
    setConversationPanelElement,
    setAttachmentPickerElement,
    setScrollElement,
    setStickToLatest,
    followReaderScroll,
    chatOpening,
    chatOpenedInstantly,
    setUnreadMessagesDividerElement,
    unreadDividerArrives,
    setVirtualRootElement,
    activeBrowserControl,
    actingBrowserControl,
    activeBrowserTab,
    allBrowserTabs,
    browserTakeoverPreview,
    browserTakeoverResolution,
    browserTakeoverTab,
    respondToBrowserTakeover,
    openBrowserTakeoverTab,
    openWaitingAgent,
    canOpenBrowserTakeoverTab,
    browserTabNotice,
    noticeBrowserTabs,
    localSignIn,
    activeChatSearchIndex,
    agentActivity,
    runningTurnRuntime,
    agentReady,
    providerUpdateRequired,
    agentActivitySpaceReserved,
    activateBrowserTab,
    yieldedBrowserTab,
    showBrowserTabOf,
    browserTabOwner,
    attachmentAction,
    attachmentDownloads,
    imageCopies,
    attachmentBusy,
    uploadFailed,
    currentUploads,
    removeUpload,
    retryUpload,
    browserAddress,
    browserSidebarOpen,
    browserExpandedOpen,
    browserControlAgent,
    browserControlForTab,
    browserControllerForTab,
    browserTabs,
    chatSearchMatches,
    chatSearchOpen,
    chatSearchQuery,
    chatSearchTotal,
    closeBrowserTab,
    takeBrowserControl,
    releaseBrowserControl,
    changeBrowserElementNotes,
    takeBrowserElementNotes,
    startedBrowserElementPickers,
    browserTeach,
    canTeachBrowserTask,
    openBrowserTeach,
    closeBrowserTeach,
    startBrowserTeach,
    stopBrowserTeach,
    closeChatSearch,
    clearNewMessages,
    closeShownSidePanelFile,
    composerError: currentComposerError,
    currentComposerError,
    currentChatError,
    currentChatErrorReference,
    currentChatErrorRun,
    currentChatErrorLink,
    currentChatErrorDetails,
    currentChatErrorNotice,
    currentChatErrorRetry,
    currentRetryModels,
    currentRetriedTurn,
    retryingTurn,
    retryCurrentTurn,
    dismissRetriedTurn,
    currentChatConversationKey,
    dismissCurrentChatErrors,
    dismissAwaitingReplies,
    stopAwaitingReply,
    clearComposerError,
    setComposerErrorForTarget,
    clearChatErrors,
    composerFocusRequest,
    composerHasContent,
    copiedMessageId,
    quotedMessageId,
    copyMessage,
    messageText,
    pasteFiles,
    releaseCutAttachments,
    clearSubmittedDraft,
    currentDraft,
    currentTarget,
    currentConversationError,
    installedSkills,
    installedSkillsLoadFailed,
    mcpServers,
    dropActive,
    editQueuedMessage,
    editingDeliveryId: currentEditingDeliveryId,
    cancelQueuedMessageEdit,
    editingPendingSave,
    expandedEmojiMessageId,
    scrollFades,
    filesOpen,
    activeRightPanel,
    sideSplits,
    paneSplit,
    paneShown,
    moveSidePanelPane,
    panelSubagentId,
    shownSubagentId,
    shownPanelThreadId,
    openPanelThread,
    closePanelThread,
    movePanelThreadToChat,
    moveThreadToPanel,
    toggleSubagentPanel,
    sidePanel,
    sidePanelOpen,
    sideDock,
    sidePanelMaximized,
    setSidePanelMaximized,
    openSidePanelPane,
    toggleSidePanel,
    focusComposer,
    closeSidePanelPane,
    openSidePanelFile,
    moveSidePanelFile,
    closeSidePanelFile,
    filePreviewOpen,
    handleChatSearchShortcut,
    hideBrowserPanel,
    jumpToLatestMessage,
    jumpToUnreadMessages,
    markMessageSeen,
    markUnreadMessages,
    markingRead,
    messageVirtualizer,
    timelineMessages,
    toggleRoutineRun,
    toggleAgentMessage,
    updateAnswers,
    timelineIndexById,
    keepPageDrawn,
    unreadBoundaryMessageId,
    moveChatSearch,
    newMessageCount,
    openAttachmentPicker,
    openBrowserAddress,
    openExternalMessageUrl,
    messageLinkRelay,
    openMessageLinkRelay,
    pasteMessageLinkRelay,
    cancelMessageLinkRelay,
    openReactionMessageId,
    openRoutineSettings,
    openRoutineRunMessage,
    openSharedFile,
    openSidebarFileExternally,
    downloadSidebarFile,
    downloadMessageImageFile,
    revealSidebarFile,
    openThreadFile,
    openWorkspaceFile,
    openWorkspaceFolder,
    openWorkspaceFolderEntry,
    openPreviewPageFile,
    previewQuoteId,
    previewFileKey,
    reloadSidebarFile,
    previewWorkspaceAgentId,
    sidebarFileBack,
    openSidebarFileBack,
    awaitingReplies,
    channel,
    pendingSendFor,
    pendingSendsHeldByFailed,
    retryPendingSend,
    editPendingSend,
    dismissPendingSend,
    presentedQueueDeliveries,
    panelDeliveries,
    sendingQueueIds,
    queueHandoffs,
    openFileFromThread,
    previewAttachment,
    openAttachedCopy,
    props,
    queuePanelVisible,
    queueOpen,
    renderedQueueDeliveries,
    reactToMessage,
    withPendingReaction,
    navigateBrowserTab,
    reloadBrowserTab,
    stopBrowserTab,
    answerBrowserPermission,
    permissionAnswerPending,
    answerBrowserHttpSignIn,
    removeAttachment,
    renderedAgentActivity,
    activeStepActivity,
    thinkingAfterStep,
    activeTurnOutputShown,
    providerSilentMinutes,
    providerOffline,
    agentProviderName,
    reorderPresentedQueue,
    replyTarget,
    replyToMessage,
    addPageText,
    addPreviewPageText,
    setPageContext,
    setPreviewPageContext,
    skillSettingsRequest,
    openSkillSettings,
    clearSkillSettingsRequest,
    instructionsSettingsRequest,
    openInstructionsSettings,
    changeMarkerActions,
    agentSettingRowRequest,
    openAgentSettingRow,
    handleAgentSettingRowRequest,
    routineSettingsRequest,
    updateRuntimeSettings,
    scheduleUnreadDividerVisibilityUpdate,
    screenOpen,
    selectAndConfirmModel,
    selectAndConfirmReasoning,
    sendSelectionInstruction,
    queueSelectionNote,
    removeSelectionNote,
    editSelectionNote,
    videoReview,
    sendMessageSelection,
    sendCardMessage,
    sendCardFile,
    saveSkillSuggestion,
    quoteRequest,
    quoteSelection,
    openQuote,
    taggableBrowserTabs,
    taggableThreads,
    taggableSections,
    openTaggedReference,
    setActiveRightPanel,
    setBrowserAddress,
    setChatSearchQuery,
    setComposerError: setScopedComposerError,
    changeFastMode,
    fastMode,
    ultrafast,
    fastModeChange,
    fastModeConfirmationOpen,
    unsavedKeyDialogOpen,
    saveKeyAndSend,
    sendWithoutKey,
    cancelUnsavedKeySend,
    confirmFastMode,
    cancelFastModeConfirmation,
    setComposerFocusRequest,
    setDropActive,
    setExpandedEmojiMessageId,
    setOpenReactionMessageId,
    setRequiredInteractionElement,
    registerPromptComposerAnswer,
    keepUnsentPromptAnswer,
    keepTypedPromptAnswers,
    typedPromptAnswersOfOpenPrompt,
    keepUnsavedKey,
    handleRoutineSettingsRequest,
    setShowComposerActions,
    settingsModel,
    settingsProvider,
    settingsOpen,
    settingsReasoning,
    setSidePanelWidth,
    sidePanelWidth,
    sidebarFilePreview,
    showBrowserPip,
    browserWindowShown,
    browserCanDetach,
    openBrowserWindow,
    reattachBrowserWindow,
    showComposerActions,
    showScrollToLatest,
    startVoiceRecording,
    stopVoiceRecording,
    stopVoiceRecordingAndSend,
    cancelVoiceRecording,
    submitComposer,
    submitComposerWithContext,
    steerComposer,
    queueComposer,
    composerAnswersPrompt,
    composerAnswerStep,
    submitting,
    unreadDividerVisible,
    unreferencedDraftAttachments,
    rowDraftAttachments,
    currentPastePreviews,
    updateCurrentDraft,
    updateScrollFade,
    updateTeamTyping,
    updateUnreadDividerVisibility,
    voiceElapsedSeconds,
    voiceLevels,
    shownVoiceStopNotice,
    dismissVoiceStopNotice,
    voiceLanguageNotice,
    dismissVoiceLanguageNotice,
    chooseOtherVoiceLanguage,
    voiceLiveText,
    voicePhase,
    voiceThreadKey,
    voiceModelProgress,
  };
}

export type ConversationViewScope = ReturnType<typeof createConversationViewScope>;

export const ConversationViewScopeContext = createContext<ConversationViewScope>();

export function useConversationViewScope(): ConversationViewScope {
  const scope = useContext(ConversationViewScopeContext);
  if (!scope) throw new Error("Conversation view scope is unavailable outside ConversationView.");
  return scope;
}
