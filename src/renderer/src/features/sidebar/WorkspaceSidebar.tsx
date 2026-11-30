import type { ChatWindowTarget } from "@openbot/contracts/ipc";
import { AGENT_NOTIFICATION_LEVELS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-notification-levels-v1";
import { CONVERSATION_UNREAD_FROM_CAPABILITY } from "@openbot/contracts/team-protocol/conversation-unread-from-v1";
import { AGENT_HIDDEN_CAPABILITY } from "@openbot/contracts/team-protocol/current";
import { MAIN_THREAD_ID } from "@openbot/ui/features/conversation/threads/thread-types";
import { Sidebar } from "@openbot/ui/features/sidebar/Sidebar";
import { SidebarChromeExtensionCard } from "@openbot/ui/features/sidebar/SidebarChromeExtensionCard";
import { SidebarCommunityCard } from "@openbot/ui/features/sidebar/SidebarCommunityCard";
import { SidebarMobileAppCard } from "@openbot/ui/features/sidebar/SidebarMobileAppCard";
import { type SidebarPromoCard, SidebarPromoDeck } from "@openbot/ui/features/sidebar/SidebarPromoDeck";
import { sidebarAgentOrder } from "@openbot/ui/features/sidebar/sidebar-agent-order";
import { sidebarChannelWaits } from "@openbot/ui/features/sidebar/sidebar-agent-states";
import type { SidebarFileDropChat } from "@openbot/ui/features/sidebar/sidebar-types";
import { teamMemberName } from "@openbot/ui/features/team/TeamPersonAvatar";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, onSettled, Show } from "solid-js";
import { appPort } from "../../app-port";
import { type ChatHistoryEntry, chatHistoryKeys } from "../../chat-history";
import { useLayout } from "../../layout";
import { DirectConversation } from "../../lazy-views";
import { useNavigation } from "../../navigation";
import { usePlatform } from "../../platform";
import { useTurns } from "../../turns";
import { useAuth } from "../account/account-context";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgentThreads } from "../agent-threads/agent-threads-context";
import type { ThreadWaits } from "../agent-threads/conversation-threads";
import { sidebarAgentThreads } from "../agent-threads/sidebar-agent-threads";
import { useAgentActions } from "../agents/agent-actions";
import { createAgentActivity } from "../agents/agent-activity";
import { agentWaitThreadId } from "../agents/agent-thread-attention";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useConversation } from "../conversation/conversation-context";
import { useConversationController } from "../conversation/conversation-controller-context";
import { useDirectMessages } from "../conversation/direct-messages-context";
import { PlannerSidebarViews } from "../planner/PlannerSidebarViews";
import { useServerActions } from "../servers/server-actions";
import { serverRoleCanAdminister } from "../servers/server-capabilities";
import { useServerScope } from "../servers/server-scope";
import { useServerSettings } from "../servers/server-settings";
import { serverUpdateBadge, showServerUpdate } from "../servers/server-update-flow";
import { useServers } from "../servers/servers-context";
import { useSettings } from "../settings/settings-context";
import { usePresence } from "../team/team-context";
import { SidebarUpdateIsland } from "../updates/SidebarUpdateIsland";
import { useWindowPage } from "../window/window-page-context";
import { createCommunityCardVisibility } from "./community-card";
import { DevWorktreeLabel } from "./DevWorktreeLabel";
import { openSectionDefaults, SectionDefaultsHost } from "./fork-section-defaults";
import { createSidebarAlertCards, SidebarAlertCards } from "./SidebarAlertCards";
import { ServerUpgradeOffer } from "./server-upgrade-offer";
import { useSidebar } from "./sidebar-context";

const MOBILE_APP_DISMISSED_STORAGE_KEY = "openbot:mobile-app-card-dismissed";
const CHROME_EXTENSION_DISMISSED_STORAGE_KEY = "openbot:chrome-extension-card-dismissed";

export function WorkspaceSidebar(props: { peopleEnabled: boolean }) {
  const { t } = useText();
  const layout = useLayout();
  const platform = usePlatform();
  const channels = useChannels();
  const windowPage = useWindowPage();
  const serverScope = useServerScope();
  const { activeServer, activeServerId, activeServerSupportsCapability } = useServers();
  const [chatWindows, setChatWindows] = createSignal<ChatWindowTarget[]>([]);
  onSettled(() => {
    const unsubscribe = appPort().onChatWindows(setChatWindows);
    void appPort()
      .getChatWindows()
      .then(setChatWindows)
      .catch(() => undefined);
    return unsubscribe;
  });
  const windowAgentIds = createMemo(
    () => new Set(chatWindows().flatMap((target) => (target.serverId === activeServerId() ? [target.agentId] : []))),
  );
  const { openServerSettings, serverSettingsOpen } = useServerSettings();
  const serverActions = useServerActions();
  const { openMobileInstall, setSkillsMarketplaceOpen } = useSettings();
  const {
    agentList,
    agentListConnecting,
    agentListSettled,
    activeAgent,
    agentSetupDraft,
    duplicatingAgentIds,
    openAgentSetup,
    userHiddenAgents,
    userHiddenAgentIds,
    userPausedAgentIds,
    userHiddenAgentsWork,
    mutedAgentIds,
  } = useAgents();
  const {
    editAgent,
    duplicateAgent,
    duplicateSection,
    duplicatingSectionIds,
    deleteAgent,
    setAgentHiddenByUser,
    setAgentMuted,
  } = useAgentActions();
  const muteSupported = () => activeServerSupportsCapability(AGENT_NOTIFICATION_LEVELS_CAPABILITY);
  const hideAllowed = () =>
    activeServerSupportsCapability(AGENT_HIDDEN_CAPABILITY) && serverRoleCanAdminister(activeServer());
  const { pendingPrompts, approvals } = useTurns();
  const {
    agentUnreadReplies,
    markAgentChatRead,
    markAgentChatUnread,
    markAllAgentMessagesRead,
    prefetchAgentConversation,
  } = useConversation();
  const { directPeople, teamPresence } = usePresence();
  const { activeDirectMember, activeDirectMemberId, directThreads } = useDirectMessages();
  const { selectAgent, selectDirectMember, setGlobalSearchVisibility, chatHistory } = useNavigation();
  const agentTasks = useAgentTasks();
  const agentThreads = useAgentThreads();
  const unreadAgentIds = createMemo(
    () => new Set(agentList().flatMap((agent) => ((agentUnreadReplies()[agent.id] ?? 0) > 0 ? [agent.id] : []))),
  );
  const newAgentThread = () =>
    agentTasks.available() && !platform.chatWindow
      ? (agentId: string) => {
          if (selectAgent(agentId)) agentThreads.startNew(agentId);
        }
      : undefined;
  const conversationController = useConversationController();
  const dropFilesOnChat = (chat: SidebarFileDropChat) => {
    const { resources, setComposerFocusRequest } = conversationController;
    const openChatId = chat.kind === "channel" ? channels.state.selectedId : activeAgentId();
    const target = chat.id === openChatId ? undefined : { agentId: chat.id, serverId: activeServerId() };
    resources.sidebarDropTarget = target;
    const focusComposer = () => setTimeout(() => setComposerFocusRequest((value) => value + 1), 0);
    setTimeout(() => {
      if (resources.sidebarDropTarget === target) resources.sidebarDropTarget = undefined;
      if (chat.kind === "channel") void channels.open(chat.id).then(focusComposer);
      else if (selectAgent(chat.id)) focusComposer();
    }, 0);
  };
  const backTarget = (): { name: string } | null => {
    const pageBack = chatHistory.pageBack();
    if (pageBack) return { name: pageBack.name };
    return chatName(chatHistory.chatUnderPage() ?? chatHistory.previous());
  };
  const chatName = (entry: ChatHistoryEntry | undefined): { name: string } | null => {
    if (!entry) return null;
    if (entry.kind === "agent") return { name: agentList().find((agent) => agent.id === entry.id)?.name ?? "" };
    if (entry.kind === "channel") {
      return { name: channels.state.channels.find((channel) => channel.id === entry.id)?.name ?? "" };
    }
    const member = directPeople().find((person) => person.id === entry.id);
    return { name: member ? teamMemberName(member) : "" };
  };
  const {
    sidebarLayout,
    collapsedSidebarSectionIds,
    mutateSidebarLayout,
    toggleSidebarSection,
    sidebarTabIds,
    setSidebarTabIds,
    pinnedSidebarItems,
    sidebarPeopleOrder,
    pinSidebarItem,
    unpinSidebarItem,
    reorderPinnedSidebarItems,
    reorderSidebarPeople,
  } = useSidebar();
  const [mobileAppDismissed, setMobileAppDismissed] = createSignal(
    window.localStorage.getItem(MOBILE_APP_DISMISSED_STORAGE_KEY) === "true",
  );
  const mobileAppCrew = createMemo(() =>
    sidebarAgentOrder(agentList(), {
      layout: sidebarLayout(),
      pinnedItems: pinnedSidebarItems(),
      hiddenAgentIds: userHiddenAgentIds(),
    }).filter((agent) => !userHiddenAgentIds().has(agent.id)),
  );
  const [chromeExtensionDismissed, setChromeExtensionDismissed] = createSignal(
    window.localStorage.getItem(CHROME_EXTENSION_DISMISSED_STORAGE_KEY) === "true",
  );
  const { centralAuth } = useAuth();
  const chromeExtensionCard: SidebarPromoCard = {
    id: "chrome-extension",
    get label() {
      return t("sidebar.chromeExtension.title");
    },
    content: () => (
      <SidebarChromeExtensionCard
        agents={mobileAppCrew()}
        onAdd={() => void appPort().openExternal("chrome-extension")}
        onDismiss={() => {
          window.localStorage.setItem(CHROME_EXTENSION_DISMISSED_STORAGE_KEY, "true");
          setChromeExtensionDismissed(true);
        }}
      />
    ),
  };
  const mobileAppPromoCard: SidebarPromoCard = {
    id: "mobile-app",
    get label() {
      return t("sidebar.mobileApp.pocketTitle");
    },
    content: () => (
      <SidebarMobileAppCard
        agents={mobileAppCrew()}
        onInstall={(phone) => openMobileInstall(phone)}
        onDismiss={() => {
          window.localStorage.setItem(MOBILE_APP_DISMISSED_STORAGE_KEY, "true");
          setMobileAppDismissed(true);
        }}
      />
    ),
  };
  const chromeExtensionCardShown = createMemo(
    () => centralAuth().status === "signed_in" && !chromeExtensionDismissed(),
  );
  const promoCards = createMemo(() => [
    ...(chromeExtensionCardShown() ? [chromeExtensionCard] : []),
    ...(mobileAppDismissed() ? [] : [mobileAppPromoCard]),
  ]);
  const communityCard = createCommunityCardVisibility();
  const alertCards = createSidebarAlertCards(activeServer);
  createEffect(serverSettingsOpen, (open, wasOpen) => {
    if (!open && wasOpen) alertCards.refresh();
  });

  const channelsListed = () => channels.supported();
  const sidebarChannels = () =>
    !channels.state.listed && (!serverScope.loaded() || channels.supported()) && serverScope.frameChannels().length > 0
      ? serverScope.frameChannels()
      : channelsListed()
        ? channels.state.channels
        : [];
  const visibleChannels = createMemo(() => sidebarChannels().filter((channel) => !channel.archived));

  /* Fork (docs/fork/FEATURES.md, "A question in a side thread marks its agent"): a side thread that
   * waits for the user, such as a routine thread that asked a question, marks its agent as waiting
   * rather than working, and selecting the row opens that thread. */
  const sidebarAttentionInput = () => ({
    agents: agentList(),
    pendingPrompts: pendingPrompts(),
    approvals: approvals(),
    sideThreads: (agentId: string) => sidebarSideThreads(agentId),
  });
  function sidebarSideThreads(agentId: string): string[] {
    // A task list loads only once its agent opened, so any thread of the agent that no channel
    // owns is a side thread here. A closed task asks nothing.
    const closed = new Set(
      (agentTasks.snapshot(agentId)?.tasks ?? []).flatMap((task) => (task.state === "closed" ? [task.threadId] : [])),
    );
    const channelThreads = new Set(
      sidebarChannels().flatMap((channel) =>
        (channel.threads ?? []).flatMap((thread) => (thread.agentId === agentId ? [thread.threadId] : [])),
      ),
    );
    const waits = [
      ...Object.values(pendingPrompts()).flatMap((event) =>
        event?.type === "prompt" && event.agentId === agentId
          ? [event.threadId]
          : event?.type === "browser-takeover-requested" && event.request.agentId === agentId
            ? [event.request.threadId]
            : [],
      ),
      ...approvals().flatMap((approval) => (approval.agentId === agentId ? [approval.threadId] : [])),
    ];
    return waits.filter(
      (threadId): threadId is string =>
        threadId !== undefined && !channelThreads.has(threadId) && !closed.has(threadId),
    );
  }
  const selectSidebarAgent = (agentId: string): boolean => {
    const own = agentList().find((agent) => agent.id === agentId)?.threadId;
    const waitThread = agentWaitThreadId(sidebarAttentionInput(), agentId);
    const selected = selectAgent(agentId, agentChatShown(agentId) ? MAIN_THREAD_ID : undefined);
    if (selected && waitThread && waitThread !== own) void agentThreads.openConversation(agentId, waitThread);
    return selected;
  };

  const { agentStates: sidebarAgentStates, agentMoods } = createAgentActivity({ sideThreads: sidebarSideThreads });

  const waits = createMemo((): ThreadWaits => {
    const prompts = Object.values(pendingPrompts());
    return {
      prompts: prompts.flatMap((event) => (event?.type === "prompt" ? [event] : [])),
      takeovers: prompts.flatMap((event) => (event?.type === "browser-takeover-requested" ? [event.request] : [])),
      approvals: approvals(),
    };
  });
  const channelWaits = createMemo(() => sidebarChannelWaits({ channels: visibleChannels(), ...waits() }));
  const activeAgentId = () => (activeDirectMember() || channels.state.selectedId ? "" : (activeAgent()?.id ?? ""));
  const agentChatShown = (agentId: string) => agentId === activeAgentId() && !windowPage.conversationCovered();
  const sideThreads = createMemo(() =>
    platform.chatWindow
      ? undefined
      : sidebarAgentThreads({
          tasks: agentTasks,
          tabs: agentThreads,
          activeAgentId,
          waits,
          openThread: (agentId, threadId) => void selectAgent(agentId, threadId),
          onNew: newAgentThread(),
        }),
  );

  return (
    <>
      <Sidebar
        channels={visibleChannels()}
        deletedChannels={sidebarChannels().filter((channel) => channel.archived)}
        activeChannelId={channels.state.selectedId}
        onSelectChannel={(id) => void channels.open(id)}
        onEditChannel={serverRoleCanAdminister(activeServer()) ? (id) => void channels.editChannel(id) : undefined}
        onDeleteChannel={channels.deletionSupported() ? channels.remove : undefined}
        onRestoreChannel={channels.deletionSupported() ? channels.restore : undefined}
        showingArchivedChannels={channelsListed() && channels.state.archived}
        onToggleArchivedChannels={channelsListed() ? channels.toggleArchived : undefined}
        onCreateChannel={channelsListed() && serverRoleCanAdminister(activeServer()) ? channels.create : undefined}
        onMarkAllRead={() => {
          void markAllAgentMessagesRead();
          void channels.markAllRead();
        }}
        hasUnread={
          agentList().some(
            (agent) => !userPausedAgentIds().has(agent.id) && (agentUnreadReplies()[agent.id] ?? 0) > 0,
          ) || channels.hasUnread()
        }
        serverName={activeServer()?.name ?? t("sidebar.topbar.localServer")}
        onOpenServerSettings={(trigger) => {
          const server = activeServer();
          if (server) openServerSettings(server.id, trigger);
        }}
        chatHistory={{
          back: backTarget(),
          forward: chatName(chatHistory.next()),
          keys: chatHistoryKeys(t),
          onBack: chatHistory.goBack,
          onForward: chatHistory.goForward,
        }}
        serverUpdate={(() => {
          const server = activeServer();
          const badge = server ? serverUpdateBadge(server.id) : null;
          return server && badge ? { ...badge, onOpen: () => void showServerUpdate(server.id) } : undefined;
        })()}
        topbarDetail={<DevWorktreeLabel />}
        serverMenu={
          platform.appInfo()
            ? {
                servers: serverActions.orderedServers(),
                view: layout.serverView(),
                onViewChange: layout.setServerView,
                onSelect: serverActions.select,
                onAdd: serverActions.add,
                onCreateLocal: serverActions.addMenuCreateLocal(),
                onInstallServer: serverActions.addMenuInstallServer(),
                addCreatesServer: serverActions.addCreatesServer(),
                hiddenServers: serverActions.hiddenServers(),
                credits: windowPage.creditsMenu(),
                ...serverActions.callbacks,
              }
            : undefined
        }
        agents={agentList()}
        activeAgentId={activeAgentId()}
        showPeople={props.peopleEnabled}
        people={directPeople()}
        directThreads={directThreads()}
        activeDirectMemberId={activeDirectMemberId()}
        agentStates={sidebarAgentStates()}
        channelWaits={channelWaits()}
        channelPreviewsPending={!channels.state.listed}
        agentMoods={agentMoods()}
        layout={sidebarLayout()}
        layoutMutable={activeServerSupportsCapability("sidebar-layout")}
        chatOrder={layout.sidebarChatOrder()}
        onChatOrderChange={layout.setSidebarChatOrder}
        tabIds={sidebarTabIds()}
        onTabIdsChange={setSidebarTabIds}
        foldersSupported={activeServerSupportsCapability("sidebar-folders-v1")}
        collapsedSectionIds={collapsedSidebarSectionIds()}
        onMutateLayout={mutateSidebarLayout}
        sectionDuplicateSupported={
          activeServerSupportsCapability("agent-duplication") && activeServerSupportsCapability("sidebar-layout")
        }
        duplicatingSectionIds={duplicatingSectionIds()}
        onDuplicateSection={duplicateSection}
        onOpenSectionSettings={activeServer()?.kind === "local" ? openSectionDefaults : undefined}
        onToggleSection={toggleSidebarSection}
        pinnedItems={pinnedSidebarItems()}
        peopleOrder={sidebarPeopleOrder()}
        onPin={pinSidebarItem}
        onUnpin={unpinSidebarItem}
        onReorderPinned={reorderPinnedSidebarItems}
        onReorderPeople={reorderSidebarPeople}
        onSelectAgent={selectSidebarAgent}
        onPrefetchAgent={prefetchAgentConversation}
        onDropFiles={platform.chatWindow ? undefined : dropFilesOnChat}
        onSelectPerson={(memberId) => void selectDirectMember(memberId)}
        onPreloadDirectConversation={props.peopleEnabled ? () => void DirectConversation.preload() : undefined}
        onCreateAgent={() => {
          channels.close();
          openAgentSetup();
        }}
        onEditAgent={editAgent}
        duplicateSupported={activeServerSupportsCapability("agent-duplication")}
        duplicatingAgentIds={duplicatingAgentIds()}
        onDuplicateAgent={duplicateAgent}
        onDeleteAgent={deleteAgent}
        userHiddenAgents={userHiddenAgents()}
        userHiddenAgentsWork={userHiddenAgentsWork()}
        unreadAgentIds={unreadAgentIds()}
        onMarkAgentRead={(agentId) => void markAgentChatRead(agentId)}
        onMarkAgentUnread={
          activeServerSupportsCapability(CONVERSATION_UNREAD_FROM_CAPABILITY)
            ? (agentId) => void markAgentChatUnread(agentId)
            : undefined
        }
        mutedAgentIds={muteSupported() ? mutedAgentIds() : undefined}
        onSetAgentMuted={muteSupported() ? (agentId, muted) => void setAgentMuted(agentId, muted) : undefined}
        onHideAgent={hideAllowed() ? (agentId) => void setAgentHiddenByUser(agentId, true) : undefined}
        onRestoreAgent={hideAllowed() ? (agentId) => void setAgentHiddenByUser(agentId, false) : undefined}
        onNewAgentThread={newAgentThread()}
        agentThreads={sideThreads()}
        onOpenAgentWindow={
          platform.landingPreview
            ? undefined
            : (agentId) => void appPort().openChatWindow({ serverId: activeServerId(), agentId })
        }
        windowAgentIds={windowAgentIds()}
        compact={layout.leftPanelCompact()}
        onExpand={layout.expandSidebar}
        onCollapse={() => layout.setSidebarClosed(true)}
        onOpenSearch={() => setGlobalSearchVisibility(true)}
        footer={
          <>
            <PlannerSidebarViews />
            <SidebarAlertCards
              cards={alertCards}
              serverName={activeServer()?.name ?? ""}
              members={teamPresence().members}
              onOpenStorage={(serverId) => openServerSettings(serverId, null, "storage")}
            />
            <Show when={!platform.landingPreview && !alertCards.shown()}>
              <SidebarPromoDeck cards={promoCards()} />
            </Show>
            <Show
              when={
                !platform.landingPreview &&
                !alertCards.shown() &&
                promoCards().length === 0 &&
                !communityCard.dismissed()
              }
            >
              <SidebarCommunityCard
                onJoinDiscord={() => void appPort().openExternal("discord")}
                onFollowX={() => void appPort().openExternal("x")}
                onDismiss={communityCard.dismiss}
              />
            </Show>
            <SidebarUpdateIsland />
          </>
        }
        onOpenMarketplace={() => setSkillsMarketplaceOpen(true)}
        agentsConnecting={agentListConnecting()}
        emptyAction={
          agentList().length === 0 && agentListSettled() && serverRoleCanAdminister(activeServer())
            ? {
                label: t("sidebar.empty.firstAgent"),
                avatarSeed: agentSetupDraft().avatarSeed,
                avatarHue: agentSetupDraft().avatarHue,
                avatarColor: agentSetupDraft().avatarColor ?? null,
                onSelect: () => {
                  channels.close();
                  openAgentSetup();
                },
              }
            : undefined
        }
      />
      <ServerUpgradeOffer
        billing={appPort().billing}
        card={alertCards.storageCard.card()}
        server={activeServer()}
        blocked={serverSettingsOpen()}
        onFreeUpSpace={(serverId) => openServerSettings(serverId, null, "storage")}
      />
      <SectionDefaultsHost />
    </>
  );
}
