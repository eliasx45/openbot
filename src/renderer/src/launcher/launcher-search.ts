// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the Search tab's sources. The same search as ⌘K
// (`createGlobalSearchModel`, the model behind GlobalSearch) over the same data as `global-search-sources.ts`
// (bots, channels, messages, files, routines, actions and settings), read through IPC because the launcher is its
// own window. Choosing a result opens it in the main window (`launcher.openItem`); an action or setting runs
// there by its id, from the main window's own `useGlobalSearchSources`.

import type { LauncherOpenItem } from "@openbot/contracts/planner-launcher";
import { Bot, CalendarClock, Store } from "@openbot/ui";
import type {
  GlobalSearchAction,
  GlobalSearchChannel,
  GlobalSearchFile,
  GlobalSearchPage,
  GlobalSearchResult,
  GlobalSearchRoutine,
  GlobalSearchSources,
  MessageHit,
} from "@openbot/ui/components/global-search-model";
import type { AgentMessage, AgentProfile } from "@openbot/ui/data";
import { toAgentProfile } from "@openbot/ui/features/agents/agent-profile";
import { useText } from "@openbot/ui/text";
import { type Accessor, createEffect, createMemo, createSignal } from "solid-js";
import { formatMessageTime, toAgentMessage } from "../app-message-projection";
import { globalSearchChannels } from "../features/channels/global-search-channels";
import { navItems, settingsTabShown } from "../features/settings/settings-tabs";

const FILE_SEARCH_LIMIT = 50;

/** The ids match `useGlobalSearchSources`'s actions, which the main window runs. */
const LAUNCHER_ACTIONS = ["new-agent", "marketplace", "schedule"] as const;

export function launcherSearchItem(result: GlobalSearchResult): LauncherOpenItem | null {
  switch (result.kind) {
    case "agent":
      return { kind: "agent", agentId: result.agent.id };
    case "channel":
      return { kind: "channel", channelId: result.channel.id };
    case "message":
      return { kind: "message", agentId: result.agent.id, messageId: result.message.id };
    case "file":
      return { kind: "message", agentId: result.file.agentId, messageId: result.file.messageId };
    case "routine":
      return result.routine.agentId
        ? { kind: "routine", agentId: result.routine.agentId, routineId: result.routine.id, name: result.routine.name }
        : null;
    case "action":
      return { kind: "search-action", id: result.action.id };
  }
}

export function createLauncherSearchSources(open: Accessor<boolean>, query: Accessor<string>) {
  const { t, sourceText } = useText();
  const [agents, setAgents] = createSignal<AgentProfile[]>([]);
  const [channels, setChannels] = createSignal<GlobalSearchChannel[] | undefined>(undefined);
  const [routines, setRoutines] = createSignal<GlobalSearchRoutine[] | undefined>(undefined);
  const [routinesLoading, setRoutinesLoading] = createSignal(false);
  let routinesWanted = false;

  const refresh = () => {
    void window.openbot.agent
      .listAgents()
      .then((list) => setAgents(list.map(toAgentProfile)))
      .catch(() => undefined);
    void window.openbot.agent
      .listChannels()
      .then((list) => setChannels(globalSearchChannels(list, sourceText)))
      .catch(() => setChannels(undefined));
    routinesWanted = false;
  };

  createEffect(open, (isOpen) => {
    if (isOpen) refresh();
  });

  // Routines need one request per bot: only once something is typed.
  createEffect(
    () => open() && query().trim() !== "" && agents().length > 0,
    (wanted) => {
      if (!wanted || routinesWanted) return;
      routinesWanted = true;
      setRoutinesLoading(true);
      const list = agents();
      const names = new Map(list.map((agent) => [agent.id, agent.name]));
      void Promise.all(list.map((agent) => window.openbot.agent.listRoutines(agent.id).catch(() => []))).then(
        (found) => {
          setRoutines(
            found.flat().map((routine) => ({
              id: routine.id,
              name: routine.name,
              agentId: routine.agentId,
              detail: names.get(routine.agentId) ?? "",
            })),
          );
          setRoutinesLoading(false);
        },
      );
    },
  );

  const runAction = (id: string) => void window.openbot.launcher.openItem({ kind: "search-action", id });

  const actions = createMemo<GlobalSearchAction[]>(() => {
    const labels: Record<(typeof LAUNCHER_ACTIONS)[number], { label: string; icon: GlobalSearchAction["icon"] }> = {
      "new-agent": { label: t("sidebar.new.agent"), icon: Bot },
      marketplace: { label: t("sidebar.topbar.openMarketplace"), icon: Store },
      schedule: { label: t("routine.calendar.open"), icon: CalendarClock },
    };
    const list: GlobalSearchAction[] = LAUNCHER_ACTIONS.map((id) => ({
      id,
      label: labels[id].label,
      group: "actions",
      icon: labels[id].icon,
      run: () => runAction(id),
    }));
    for (const item of navItems) {
      if (!settingsTabShown(item.value, { platform: undefined, chatWindow: false })) continue;
      list.push({
        id: `settings:${item.value}`,
        label: t(item.titleKey),
        detail: t("conversation.globalSearch.appSettings"),
        group: "settings",
        icon: item.icon,
        run: () => runAction(`settings:${item.value}`),
      });
    }
    return list;
  });

  async function searchMessages(text: string, cursor?: string): Promise<GlobalSearchPage<MessageHit>> {
    const page = await window.openbot.agent.searchConversationMessages({
      query: text,
      ...(cursor === undefined ? {} : { cursor }),
      limit: 100,
      includeSideThreads: true,
    });
    return {
      results: page.results.map((result) => ({
        agentId: result.agentId,
        message: toAgentMessage(result.message, result.agentId) satisfies AgentMessage,
      })),
      total: page.total,
      nextCursor: page.nextCursor,
    };
  }

  async function searchFiles(text: string, cursor?: string): Promise<GlobalSearchPage<GlobalSearchFile>> {
    const page = await window.openbot.agent.searchConversationFiles({
      query: text,
      ...(cursor === undefined ? {} : { cursor }),
      limit: FILE_SEARCH_LIMIT,
    });
    return {
      results: page.results.map((result) => ({
        id: result.attachment.id,
        name: result.attachment.name,
        agentId: result.agentId,
        messageId: result.messageId,
        time: formatMessageTime(result.createdAt),
      })),
      nextCursor: page.nextCursor,
    };
  }

  const sources: GlobalSearchSources = {
    get open() {
      return open();
    },
    get agents() {
      return agents();
    },
    get channels() {
      return channels();
    },
    get routines() {
      return routines();
    },
    get routinesLoading() {
      return routinesLoading();
    },
    get actions() {
      return actions();
    },
    onSearchMessages: searchMessages,
    onSearchFiles: searchFiles,
  };
  return { sources, agents, refresh };
}
