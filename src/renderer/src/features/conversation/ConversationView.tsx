import { agentProviderDescriptor, isKnownAgentProvider } from "@openbot/contracts/agent-providers";
import { DEFAULT_AGENT_ACCESS } from "@openbot/contracts/ipc";
import { ConfirmDialog } from "@openbot/ui";
import { sidePanelCoversChat } from "@openbot/ui/components/SettingsPanel";
import { AgentFolderDropOverlay, createAgentFolders } from "@openbot/ui/features/conversation/AgentFolders";
import { MessageSelectionActions } from "@openbot/ui/features/conversation/SelectionActions";
import { SideThreadsStrip } from "@openbot/ui/features/conversation/threads/SideThreadsStrip";
import { CoveredVoiceRecording } from "@openbot/ui/features/conversation/VoiceRecordingMorph";
import { VideoReviewContext } from "@openbot/ui/features/conversation/video-review/video-review-context";
import { useText } from "@openbot/ui/text";
import { Portal } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js";
import { deviceQuoteShortcut } from "../../send-shortcut-preference";
import { agentFolderCalls } from "./agent-folders-port";
import { ConversationComposer } from "./ConversationComposer";
import { ConversationHeader } from "./ConversationHeader";
import { ConversationPanels } from "./ConversationPanels";
import { ConversationThread } from "./ConversationThread";
import { ConversationTimeline } from "./ConversationTimeline";
import { ConversationViewScopeContext, createConversationViewScope } from "./conversation-scope";
import type { ConversationProps } from "./conversation-types";
import { lowerSplitShare, sideSplitShare } from "./side-split-layout";
import { conversationOwnerId } from "./stores/composer-store";

function isDragLeavingConversation(currentTarget: HTMLElement, relatedTarget: EventTarget | null): boolean {
  return !(relatedTarget instanceof Node && currentTarget.contains(relatedTarget));
}

export function ConversationView(props: ConversationProps) {
  const scope = createConversationViewScope(props);
  const {
    agentReady,
    browserSidebarOpen,
    dropActive,
    filePreviewOpen,
    activeRightPanel,
    sidePanelMaximized: scopeSidePanelMaximized,
    sidePanelOpen,
    sideDock,
    sideSplits,
    handleChatSearchShortcut,
    sendMessageSelection,
    queueSelectionNote,
    quoteSelection,
    conversationPanelElement,
    setConversationPanelElement,
    setDropActive,
    sidePanelWidth,
    toggleSidePanel,
    focusComposer,
    submitting,
    sideThreadOpen,
    fastModeConfirmationOpen,
    confirmFastMode,
    cancelFastModeConfirmation,
    unsavedKeyDialogOpen,
    saveKeyAndSend,
    sendWithoutKey,
    cancelUnsavedKeySend,
    voicePhase,
    voiceLevels,
    voiceElapsedSeconds,
    stopVoiceRecording,
    cancelVoiceRecording,
  } = scope;
  const { t } = useText();
  const sidePanelToggleState = () => {
    if (scope.channel?.readOnly()) return undefined;
    return sidePanelOpen() ? "open" : "closed";
  };
  const sidePanelUsesBrowserWidth = () => {
    const mode = activeRightPanel();
    if (mode === "browser") return browserSidebarOpen();
    if (mode === "file-preview") return filePreviewOpen();
    return sidePanelOpen();
  };
  // Fork (docs/fork/FEATURES.md, "The side panel and the chat move as one"): the chat's width class
  // (`browser-panel-active`) follows the click at once; while the panel slides, side-panel.css animates
  // the chat's width on the panel's clock, so the class only places what sits against the chat's edge.
  // The docked styles stay while the panel slides out, and so does a maximized panel's width (closing
  // clears `maximized` at once).
  const sidePanelDocked = () => sideDock.state() !== "closed";
  const sidePanelMaximized = createMemo<boolean>((previous) => {
    const state = sideDock.state();
    if (state === "closing") return previous ?? false;
    return state !== "closed" && scopeSidePanelMaximized();
  });
  const [conversationWidth, setConversationWidth] = createSignal(0);
  onSettled(() => {
    const element = conversationPanelElement();
    if (!element) return;
    const observer = new ResizeObserver(() => setConversationWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  });
  const narrowSidePanel = () => sidePanelDocked() && sidePanelCoversChat(conversationWidth());
  const sidePanelOverlays = () => narrowSidePanel() && !sidePanelMaximized();
  const closeOverlaidSidePanel = () => {
    toggleSidePanel();
    focusComposer();
  };
  const sideSplitsShown = () => sidePanelDocked() && sideSplits().length > 0;
  const sideSplitStyle = () => {
    const count = sideSplits().length;
    const share = sideSplitShare(count);
    const lower = lowerSplitShare();
    return `; --side-split-count: ${count}${share === null ? "" : `; --side-split-share: ${share}`}${lower === null ? "" : `; --side-split-lower: ${lower}`}`;
  };
  const folderCalls = agentFolderCalls();
  function folderDropAgent() {
    const agent = props.agent;
    if (!agent || props.server?.kind !== "local" || props.runtime) return undefined;
    if (isKnownAgentProvider(agent.provider) && agentProviderDescriptor(agent.provider).foldersInFullAccess)
      return agent;
    return (agent.access ?? DEFAULT_AGENT_ACCESS) === "workspace" ? agent : undefined;
  }
  const chatFolders = createAgentFolders(() => {
    const agent = folderDropAgent();
    return agent ? { agentId: agent.id, agentName: agent.name, calls: folderCalls } : undefined;
  });
  createEffect(
    () => props.globalOverlayOpen,
    (open) => {
      if (open) setDropActive(false);
    },
  );
  return (
    <ConversationViewScopeContext value={scope}>
      <main
        ref={(element) => {
          setConversationPanelElement(element);
          element.addEventListener("drop", () => setTimeout(() => setDropActive(false)), { capture: true });
        }}
        aria-label={t("conversation.view.label")}
        onKeyDown={handleChatSearchShortcut}
        class={[
          "conversation-panel",
          {
            "conversation-drop-active": dropActive(),
            "browser-panel-active": sidePanelUsesBrowserWidth(),
            "side-panel-docked": sidePanelDocked(),
            "side-panel-maximized": sidePanelMaximized(),
            "side-panel-narrow": narrowSidePanel(),
            "side-panel-overlay": sidePanelOverlays(),
            "side-panel-split": sideSplitsShown(),
          },
        ]}
        data-side-dock={sideDock.state()}
        data-side-toggle={sidePanelToggleState()}
        onAnimationEnd={sideDock.onAnimationEnd}
        style={`--settings-panel-width: ${sidePanelWidth()}px; --browser-panel-width: ${sidePanelWidth()}px; --side-panel-width: ${sidePanelWidth()}px${sideSplitStyle()}`}
        onDragEnter={(event) => {
          if (!props.globalOverlayOpen && event.dataTransfer?.types.includes("Files")) setDropActive(true);
        }}
        onDragOver={(event) => {
          if (!props.globalOverlayOpen && event.dataTransfer?.types.includes("Files")) event.preventDefault();
        }}
        onDragLeave={(event) => {
          if (isDragLeavingConversation(event.currentTarget, event.relatedTarget)) setDropActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          if (props.runtime?.importFiles) void props.runtime.importFiles([...(event.dataTransfer?.files ?? [])]);
        }}
      >
        <MessageSelectionActions
          contextKey={conversationOwnerId(props)}
          disabled={
            !conversationOwnerId(props) ||
            props.channel?.readOnly() === true ||
            !agentReady() ||
            submitting() ||
            sideThreadOpen()
          }
          onSend={sendMessageSelection}
          onQuote={quoteSelection}
          onQueueNote={queueSelectionNote}
          quoteShortcut={deviceQuoteShortcut(props.platform)}
        />
        <Show when={dropActive()}>
          <Show
            when={folderDropAgent()}
            fallback={<div class="attachment-drop-overlay">{t("conversation.view.drop")}</div>}
          >
            {(agent) => (
              <AgentFolderDropOverlay
                agentName={agent().name}
                onDropFolders={(folders) => void chatFolders.drop(folders)}
              />
            )}
          </Show>
        </Show>
        <ConversationHeader />
        {props.notice}
        <Show when={!sideThreadOpen() && props.threads}>
          {(threads) => (
            <SideThreadsStrip
              threads={threads().header.threads}
              onOpen={threads().header.onOpen}
              onArchive={threads().header.onArchive}
              onDelete={threads().header.onDelete}
            />
          )}
        </Show>

        {/* Fork (docs/fork/FEATURES.md, "video-comments"): full-screen chat videos add frame comments to the pile. */}
        <VideoReviewContext value={scope.videoReview}>
          <Show when={props.channel?.feed?.shown() && props.channel.feed} fallback={<ConversationTimeline />}>
            {(feed) => {
              const FeedView = feed().View;
              return <FeedView />;
            }}
          </Show>
        </VideoReviewContext>
        <ConversationComposer />
        <Show when={sideThreadOpen()}>
          <ConversationThread />
        </Show>

        <Show when={sidePanelOverlays()}>
          <div class="side-panel-scrim" aria-hidden="true" onClick={closeOverlaidSidePanel} />
        </Show>
        <ConversationPanels onOpenUsage={props.onOpenUsage} />
        <Show when={props.workspaceCovered && voicePhase() === "recording"}>
          <Portal>
            <CoveredVoiceRecording
              levels={voiceLevels()}
              elapsedSeconds={voiceElapsedSeconds()}
              onCancel={cancelVoiceRecording}
              onFinish={stopVoiceRecording}
            />
          </Portal>
        </Show>
        <ConfirmDialog
          open={fastModeConfirmationOpen()}
          tone="default"
          title={t("composer.fastMode.confirmTitle")}
          description={t("composer.fastMode.confirmDescription")}
          confirmLabel={t("composer.fastMode.confirm")}
          onConfirm={confirmFastMode}
          onCancel={cancelFastModeConfirmation}
        />
        <ConfirmDialog
          open={unsavedKeyDialogOpen()}
          tone="default"
          title={t("composer.unsavedKey.title")}
          description={t("composer.unsavedKey.description")}
          confirmLabel={t("composer.unsavedKey.save")}
          secondaryLabel={t("composer.unsavedKey.send")}
          onSecondary={sendWithoutKey}
          onConfirm={saveKeyAndSend}
          onCancel={cancelUnsavedKeySend}
        />
      </main>
    </ConversationViewScopeContext>
  );
}
