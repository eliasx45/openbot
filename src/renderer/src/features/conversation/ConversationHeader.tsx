import { foreignProvider, isKnownAgentProvider } from "@openbot/contracts/agent-providers";
import {
  type AgentModelId,
  type AgentProviderRef,
  type AgentReasoningEffort,
  agentNextProviderAccountId,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerDisplayName,
  workspaceAccessEnforced,
} from "@openbot/contracts/ipc";
import { reasoningLabel } from "@openbot/ui/components/ProviderModelPicker";
import { findModelOption, providerAccountName } from "@openbot/ui/components/provider-accounts";
import { ConversationHeader as SharedConversationHeader } from "@openbot/ui/features/conversation/ConversationHeader";
import { TEAM_ATTENTION_STATES } from "@openbot/ui/features/conversation/TeamBoard";
import { ThreadHeader } from "@openbot/ui/features/conversation/threads/ThreadHeader";
import { DRAFT_THREAD_ID, MAIN_THREAD_ID, threadBusy } from "@openbot/ui/features/conversation/threads/thread-types";
import { Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { teamBoardLeadId, useTeamBoard } from "../team-board/team-board-store";
import { useConversationViewScope } from "./conversation-scope";
import { createThreadModelPicker } from "./thread-model-picker";

const loadAgentSettingsPanel = () => import("./AgentSettingsPanel");

interface BadgeRuntime {
  provider: AgentProviderRef;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId?: string | undefined;
}

import { useText } from "@openbot/ui/text";

export function ConversationHeader() {
  const { t } = useText();
  const {
    agentActivity,
    channel,
    fastMode,
    ultrafast,
    fastModeChange,
    pendingAccountPick,
    props,
    runningTurnRuntime,
    selectAndConfirmModel,
    selectAndConfirmReasoning,
    setActiveRightPanel,
    settingsModel,
    settingsProvider,
    settingsReasoning,
    sideThreadOpen,
    messagePins,
    replyJump,
    moveThreadToPanel,
    startNewThread,
    activeRightPanel,
    openSidePanelPane,
    closeSidePanelPane,
  } = useConversationViewScope();
  // Fork (docs/fork/FEATURES.md #134): the header button of a lead's team board.
  const teamBoard = useTeamBoard(() => teamBoardLeadId(props, channel));
  const team = () => {
    const rows = teamBoard.lead()?.rows ?? [];
    // Fork (docs/fork/FEATURES.md #150): bots drafting planner tasks show on the board too.
    const drafts = teamBoard.drafts();
    if (rows.length === 0 && drafts.length === 0) return undefined;
    const open = activeRightPanel() === "team";
    return {
      teammates: new Set([...rows.map((row) => row.teammateId), ...drafts.map((draft) => draft.agentId)]).size,
      working:
        rows.filter((row) => row.activity === "working").length +
        drafts.filter((draft) => draft.state === "running").length,
      attention: rows.filter((row) => TEAM_ATTENTION_STATES.has(row.state)).length,
      open,
      onToggle: () => (open ? closeSidePanelPane("team") : openSidePanelPane("team")),
    };
  };
  const runningThreads = () => props.threads?.running ?? 0;
  const openMainChat = () => {
    const header = props.threads?.header;
    return header && !mainShown() ? () => header.onOpen(MAIN_THREAD_ID) : undefined;
  };
  const mainShown = () => (channel ? props.threads?.header.activeId === MAIN_THREAD_ID : !sideThreadOpen());
  const titleSelected = () => (props.threads ? mainShown() : undefined);
  const viewTaskId = () => (sideThreadOpen() ? (props.threads?.open?.id ?? DRAFT_THREAD_ID) : undefined);
  let pinOpens = 0;
  async function openPin(key: string): Promise<void> {
    const pin = messagePins.pin(key);
    if (!pin) return;
    const open = ++pinOpens;
    const opened =
      pin.taskId === null && !sideThreadOpen()
        ? await replyJump.jumpTo(pin.messageId)
        : ((await props.threads?.onOpenMessage(pin.taskId, pin.messageId)) ?? false);
    if (opened || open !== pinOpens) return;
    actionToast.error(t("chat.pins.missing"));
    messagePins.load();
  }
  const pinnedMessages = () => {
    if (!messagePins.available()) return undefined;
    return {
      pins: messagePins.items(viewTaskId()),
      agents: props.agents,
      onOpenChange: (open: boolean) => {
        if (open) messagePins.load();
      },
      onJump: (key: string) => void openPin(key),
      onUnpin: (key: string) => {
        const pin = messagePins.pin(key);
        if (pin) messagePins.set(pin.taskId ?? undefined, pin.messageId, false);
      },
    };
  };
  const working = () => agentActivity() === "Working";
  const accountPick = () => {
    const agent = props.agent;
    if (!agent) return undefined;
    const pick = pendingAccountPick(props.server?.id ?? "local", agent.id);
    const savedAccountId = agentNextProviderAccountId(agent);
    if (!pick || (pick.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) === (savedAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID))
      return undefined;
    return pick.saving || pick.shownAccountId === savedAccountId ? pick : undefined;
  };
  const pickerAccountId = () => {
    const agent = props.agent;
    if (!agent) return undefined;
    const pick = accountPick();
    return pick ? (pick.accountId ?? undefined) : agentNextProviderAccountId(agent);
  };
  const accountId = (runtime: BadgeRuntime) => runtime.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  const accountName = (runtime: BadgeRuntime) =>
    providerAccountName(
      t,
      props.agentStatus?.providers?.find((status) => status.id === runtime.provider)?.accounts ?? [],
      accountId(runtime),
    );
  function runtimeLabel(runtime: BadgeRuntime, other: BadgeRuntime): string {
    const { provider, model, reasoningEffort } = runtime;
    const label = findModelOption(props.modelOptions, props.agentStatus?.providers, provider, model)?.name ?? model;
    const fields: string[] = [];
    if (provider !== other.provider) {
      fields.push(isKnownAgentProvider(provider) ? providerDisplayName(provider) : String(provider));
    } else if (accountId(runtime) !== accountId(other)) fields.push(accountName(runtime));
    fields.push(label);
    if (reasoningEffort !== other.reasoningEffort) fields.push(reasoningLabel(reasoningEffort, t));
    return fields.join(" · ");
  }
  const keepRunningRuntime = () => {
    const agent = props.agent;
    const queued = agent?.pendingRuntime;
    if (!agent || !queued || !isKnownAgentProvider(agent.provider)) return undefined;
    const provider = agent.provider;
    const sameProvider = queued.provider === provider;
    if (sameProvider && props.server?.kind === "remote") return undefined;
    const accountId = sameProvider ? (agent.providerAccountId ?? null) : agent.providerAccountId;
    return () => void selectAndConfirmModel(agent.model, provider, accountId, agent.reasoningEffort);
  };
  const pendingModel = () => {
    const agent = props.agent;
    if (!agent || !(working() || runningThreads() > 0)) return undefined;
    const running: BadgeRuntime = (working() ? runningTurnRuntime() : null) ?? agent;
    const next: BadgeRuntime = agent.pendingRuntime ?? {
      provider: settingsProvider(),
      model: settingsModel(),
      reasoningEffort: settingsReasoning(),
      providerAccountId: agent.providerAccountId,
    };
    if (
      running.provider === next.provider &&
      running.model === next.model &&
      running.reasoningEffort === next.reasoningEffort &&
      accountId(running) === accountId(next)
    )
      return undefined;
    const labels = { running: runtimeLabel(running, next), next: runtimeLabel(next, running) };
    if (working() || !agent.pendingRuntime) return labels;
    return { ...labels, waitsFor: waitsFor(), waitsForThreads: true, onKeepRunning: keepRunningRuntime() };
  };
  /**
   * Fork: the side thread whose turn holds a queued change while the agent's own chat runs none. A
   * thread that waits for the user comes first: only the user can end its turn.
   */
  const waitsFor = () => {
    const header = props.threads?.header;
    if (!props.agent?.pendingRuntime || working() || !header) return undefined;
    const busy = header.threads.filter((thread) => threadBusy(thread));
    const thread = busy.find((candidate) => candidate.status.kind === "waiting") ?? busy[0];
    return thread ? { title: thread.title, onOpen: () => header.onOpen(thread.id) } : undefined;
  };
  const threadModel = () => props.threads?.model;
  const threadPicker = createThreadModelPicker({
    t,
    threadModel,
    agentModel: () => {
      const providerAccountId = pickerAccountId();
      return {
        provider: settingsProvider(),
        model: settingsModel(),
        reasoningEffort: settingsReasoning(),
        ...(providerAccountId ? { providerAccountId } : {}),
      };
    },
    modelOptions: () => props.modelOptions,
    agentStatus: () => props.agentStatus,
  });
  const { ownModel, shownChoice, shownEffort } = threadPicker;
  const shownPendingModel = () => (ownModel() || accountPick()?.saving ? undefined : pendingModel());
  const pickerLabel = () => (threadModel() ? t("provider.picker.threadModel") : undefined);
  const pickerFastModeChange = () => (threadModel() ? undefined : fastModeChange());
  const shownForeignProvider = () => (props.agent && !ownModel() ? foreignProvider(props.agent.provider) : undefined);
  return (
    <SharedConversationHeader
      agent={props.agent}
      title={
        channel ? (
          <channel.HeaderTitle
            onOpenSettings={() => setActiveRightPanel("settings")}
            onOpenChat={openMainChat()}
            selected={titleSelected()}
          />
        ) : undefined
      }
      onSettingsIntent={() => void loadAgentSettingsPanel()}
      onOpenSettings={() => setActiveRightPanel("settings")}
      onOpenChat={openMainChat()}
      titleSelected={titleSelected()}
      pendingModel={shownPendingModel()}
      switchingModel={!ownModel() && accountPick()?.saving === true}
      modelPicker={{
        provider: shownChoice().provider,
        foreignProvider: shownForeignProvider(),
        value: shownChoice().model,
        reasoningEffort: shownEffort(),
        ariaLabel: pickerLabel(),
        scope: threadPicker.scope(),
        disabled: threadPicker.readOnly(),
        modelOptions: props.modelOptions,
        agentStatus: props.agentStatus,
        runtimeStatuses: props.providerRuntimeStatuses,
        customProviders: props.customProviders,
        customAgents: props.customAgents,
        onDownloadProvider: props.onDownloadProvider,
        onCancelProviderDownload: props.onCancelProviderDownload,
        onConnectProvider: props.onConnectProvider,
        canConnectProvider: props.canConnectProvider,
        onManageProviders: props.onManageProviders,
        disabledReason: threadPicker.readOnly() ? undefined : t("conversation.header.modelsUnavailable"),
        accountChoice: true,
        confirmsSelection: accountPick() === undefined,
        providerAccountId: threadPicker.shownAccountId(),
        workspaceOnly: props.agent ? workspaceAccessEnforced(props.agent) : false,
        accountUsage: props.accountUsage,
        onChange: threadModel() ? threadPicker.chooseModel : selectAndConfirmModel,
        onReasoningEffortChange: threadModel() ? threadPicker.chooseEffort : selectAndConfirmReasoning,
        fastMode: fastMode(),
        ultrafast: ultrafast(),
        onFastModeChange: pickerFastModeChange(),
      }}
      remoteControl={
        props.remoteDesktopEnabled !== false && props.server?.kind === "remote" && !props.server.thisComputer
          ? {
              enabled: Boolean(props.remoteDesktopSessionActive || props.server.state === "online"),
              active: Boolean(props.remoteDesktopSessionActive),
              visible: Boolean(props.remoteDesktopVisible),
              onOpen: (trigger) => {
                if (props.server) void props.onOpenRemoteDesktop(props.server.id, trigger);
              },
            }
          : undefined
      }
      threads={
        <Show when={props.threads}>
          {(threads) => (
            <ThreadHeader
              {...threads().header}
              besideIds={activeRightPanel() === "thread" ? threads().side.tabs.map((thread) => thread.id) : undefined}
              onNew={startNewThread}
              onMoveToSide={moveThreadToPanel}
            />
          )}
        </Show>
      }
      team={team()}
      pinnedMessages={pinnedMessages()}
    />
  );
}
