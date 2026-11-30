// The search behind ⌘K (GlobalSearch) as a model: the sections and results for a tab and a query, with the
// remote message and file searches. The dialog renders it; the fork's launcher (docs/fork/FEATURES.md,
// "⌥Space launcher") renders the same model in its Search tab.
import { agentMentionRank } from "@openbot/contracts/agent-mention-rank";
import { markdownPreviewText } from "@openbot/contracts/markdown-preview-text";
import type { AppTextKey } from "@openbot/i18n";
import type { Settings } from "@openbot/ui";
import type { AgentMessage, AgentProfile } from "@openbot/ui/data";
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { normalizedSearchText } from "./global-search-text";

export const SEARCH_TABS = ["all", "agents", "channels", "messages", "files", "routines"] as const;
export type SearchTab = (typeof SEARCH_TABS)[number];

export interface GlobalSearchChannel {
  id: string;
  name: string;
  detail?: string | undefined;
}

export interface GlobalSearchFile {
  id: string;
  name: string;
  agentId: string;
  messageId: string;
  time: string;
}

export interface GlobalSearchRoutine {
  id: string;
  name: string;
  agentId?: string;
  detail: string;
}

export interface GlobalSearchAction {
  id: string;
  label: string;
  group: "actions" | "settings";
  icon: typeof Settings;
  detail?: string | undefined;
  keywords?: string;
  run: () => void;
}

export type AgentResult = { kind: "agent"; agent: AgentProfile };
export type ChannelResult = { kind: "channel"; channel: GlobalSearchChannel };
export type MessageResult = { kind: "message"; agent: AgentProfile; message: AgentMessage };
export type FileResult = { kind: "file"; agent: AgentProfile; file: GlobalSearchFile };
export type RoutineResult = { kind: "routine"; routine: GlobalSearchRoutine; agent: AgentProfile | undefined };
export type ActionResult = { kind: "action"; action: GlobalSearchAction };
export type ResultData = AgentResult | ChannelResult | MessageResult | FileResult | RoutineResult | ActionResult;
export type Option = { key: string; label: string; text: string };
export type GlobalSearchResult = ResultData & Option;

export type SectionKey = "agents" | "channels" | "messages" | "files" | "routines" | "actions" | "settings";

export interface GlobalSearchSection {
  key: SectionKey;
  total: number;
  more: boolean;
  items: GlobalSearchResult[];
}

export interface GlobalSearchPage<T> {
  results: T[];
  total?: number | undefined;
  nextCursor: string | null;
}

export type PagedSearch<T> = (query: string, cursor?: string) => Promise<GlobalSearchPage<T>>;
export type MessageHit = { agentId: string; message: AgentMessage };

const ALL_SECTION_LIMIT = 5;
const SEARCH_DEBOUNCE_MS = 150;

export const GLOBAL_SEARCH_TAB_LABEL = {
  all: "conversation.globalSearch.tab.all",
  agents: "conversation.globalSearch.tab.agents",
  channels: "conversation.globalSearch.tab.channels",
  messages: "conversation.globalSearch.tab.messages",
  files: "conversation.globalSearch.tab.files",
  routines: "conversation.globalSearch.tab.routines",
} as const satisfies Record<SearchTab, AppTextKey>;

export const GLOBAL_SEARCH_SECTION_LABEL = {
  agents: "conversation.globalSearch.tab.agents",
  channels: "conversation.globalSearch.tab.channels",
  messages: "conversation.globalSearch.tab.messages",
  files: "conversation.globalSearch.tab.files",
  routines: "conversation.globalSearch.tab.routines",
  actions: "conversation.globalSearch.section.actions",
  settings: "conversation.globalSearch.section.settings",
} as const satisfies Record<SectionKey, AppTextKey>;

export function isSearchTab(value: string): value is SearchTab {
  return SEARCH_TABS.some((tab) => tab === value);
}

export function messagePreview(message: AgentMessage): string {
  return markdownPreviewText(message.body);
}

function resultKey(result: ResultData): string {
  switch (result.kind) {
    case "agent":
      return `agent:${result.agent.id}`;
    case "channel":
      return `channel:${result.channel.id}`;
    case "message":
      return `message:${result.agent.id}:${result.message.id}`;
    case "file":
      return `file:${result.file.agentId}:${result.file.messageId}:${result.file.id}`;
    case "routine":
      return `routine:${result.routine.id}`;
    case "action":
      return `action:${result.action.id}`;
  }
}

function resultLabel(result: ResultData): string {
  switch (result.kind) {
    case "agent":
      return result.agent.name;
    case "channel":
      return result.channel.name;
    case "message":
      return messagePreview(result.message);
    case "file":
      return result.file.name;
    case "routine":
      return result.routine.name;
    case "action":
      return result.action.label;
  }
}

function resultSearchText(result: ResultData): string {
  switch (result.kind) {
    case "agent":
      return normalizedSearchText(
        `${result.agent.name} ${result.agent.title} ${result.agent.description} ${result.agent.preview}`,
      );
    case "channel":
      return normalizedSearchText(result.channel.name);
    case "message":
      return normalizedSearchText(
        `${messagePreview(result.message)} ${result.agent.name} ${result.agent.title} ${result.agent.description}`,
      );
    case "file":
      return normalizedSearchText(`${result.file.name} ${result.agent.name}`);
    case "routine":
      return normalizedSearchText(`${result.routine.name} ${result.routine.detail}`);
    case "action":
      return normalizedSearchText(
        `${result.action.label} ${result.action.detail ?? ""} ${result.action.keywords ?? ""}`,
      );
  }
}

function indexed<T extends ResultData>(results: T[]): Array<T & Option> {
  return results.map((result) => ({
    ...result,
    key: resultKey(result),
    label: resultLabel(result),
    text: resultSearchText(result),
  }));
}

export function matchingGlobalSearch<T extends GlobalSearchResult>(items: T[], query: string): T[] {
  return query ? items.filter((item) => item.text.includes(query)) : items;
}

function matchingAgents(items: Array<AgentResult & Option>, query: string): Array<AgentResult & Option> {
  const ranked = matchingGlobalSearch(items, query).map((item) => ({
    item,
    rank: agentMentionRank(item.agent, query) ?? Number.MAX_VALUE,
  }));
  ranked.sort((left, right) => left.rank - right.rank);
  return ranked.map(({ item }) => item);
}

function section(
  key: SectionKey,
  results: GlobalSearchResult[],
  options: { limit?: number | undefined; total?: number | undefined; more?: boolean } = {},
): GlobalSearchSection {
  return {
    key,
    total: Math.max(options.total ?? 0, results.length),
    more: options.more ?? false,
    items: options.limit === undefined ? results : results.slice(0, options.limit),
  };
}

export function sectionOf(value: GlobalSearchResult | GlobalSearchSection): GlobalSearchSection | undefined {
  return "items" in value ? value : undefined;
}

export function resultOf(value: GlobalSearchResult | GlobalSearchSection): GlobalSearchResult | undefined {
  return "kind" in value ? value : undefined;
}

interface RemoteSearch<T> {
  items: Accessor<T[]>;
  total: Accessor<number | undefined>;
  hasMore: Accessor<boolean>;
  pending: Accessor<boolean>;
  failed: Accessor<boolean>;
  retry: () => void;
  loadMore: () => void;
}

function createRemoteSearch<T>(
  request: () => { search: PagedSearch<T>; query: string } | null,
  key: (item: T) => string,
): RemoteSearch<T> {
  type Request = ReturnType<typeof request>;
  type Loaded = { items: T[]; total?: number | undefined; cursor: string | null };
  const empty: Loaded = { items: [], cursor: null };
  const requested = createMemo(request);
  const [answered, setAnswered] = createSignal<Request>(null);
  const pending = () => {
    const current = requested();
    return current !== null && answered() !== current;
  };
  const [loaded, setLoaded] = createSignal<Loaded>(empty);
  const [failed, setFailed] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest = 0;
  let active: { search: PagedSearch<T>; query: string } | null = null;
  let cursor: string | null = null;
  let failedCursor: string | null = null;
  let loading = false;
  const show = (next: Loaded) => {
    cursor = next.cursor;
    loading = false;
    setLoaded(next);
  };
  function loadFirst(next: { search: PagedSearch<T>; query: string }): void {
    const current = latest;
    loading = true;
    next.search(next.query).then(
      (page) => {
        if (current !== latest) return;
        show({ items: page.results, total: page.total, cursor: page.nextCursor });
        setAnswered(next);
      },
      () => {
        if (current !== latest) return;
        show(empty);
        setAnswered(next);
        failedCursor = null;
        setFailed(true);
      },
    );
  }
  createEffect(requested, (next) => {
    if (timer) clearTimeout(timer);
    ++latest;
    active = next;
    cursor = null;
    setFailed(false);
    if (!next) {
      show(empty);
      return;
    }
    loading = true;
    timer = setTimeout(() => loadFirst(next), SEARCH_DEBOUNCE_MS);
  });
  onCleanup(() => {
    if (timer) clearTimeout(timer);
  });

  function loadMore(): void {
    if (!active || !cursor || loading) return;
    const current = latest;
    const requested = cursor;
    loading = true;
    active.search(active.query, cursor).then(
      (page) => {
        if (current !== latest) return;
        cursor = page.nextCursor;
        loading = false;
        setLoaded((previous) => {
          const seen = new Set(previous.items.map(key));
          return {
            items: [...previous.items, ...page.results.filter((item) => !seen.has(key(item)))],
            total: page.total ?? previous.total,
            cursor: page.nextCursor,
          };
        });
      },
      () => {
        if (current !== latest) return;
        cursor = null;
        loading = false;
        failedCursor = requested;
        setLoaded((previous) => ({ ...previous, cursor: null }));
        setFailed(true);
      },
    );
  }

  function retry(): void {
    if (!active || loading || !failed()) return;
    setFailed(false);
    if (failedCursor === null) {
      ++latest;
      setAnswered(null);
      loadFirst(active);
      return;
    }
    cursor = failedCursor;
    setLoaded((previous) => ({ ...previous, cursor: failedCursor }));
    loadMore();
  }

  return {
    items: () => loaded().items,
    total: () => loaded().total,
    hasMore: () => loaded().cursor !== null,
    pending,
    failed,
    retry,
    loadMore,
  };
}

/** Where the model reads its data: GlobalSearch's props, or the launcher's own sources. */
export interface GlobalSearchSources {
  open: boolean;
  agents: AgentProfile[];
  channels?: GlobalSearchChannel[] | undefined;
  routines?: GlobalSearchRoutine[] | undefined;
  routinesLoading?: boolean | undefined;
  actions?: GlobalSearchAction[] | undefined;
  onSearchMessages?: PagedSearch<MessageHit> | undefined;
  onSearchFiles?: PagedSearch<GlobalSearchFile> | undefined;
}

export function createGlobalSearchModel(
  source: GlobalSearchSources,
  tab: Accessor<SearchTab>,
  query: Accessor<string>,
) {
  const visibleTabs = createMemo(() =>
    SEARCH_TABS.filter(
      (candidate) =>
        (candidate !== "channels" || source.channels !== undefined) &&
        (candidate !== "messages" || source.onSearchMessages !== undefined) &&
        (candidate !== "files" || source.onSearchFiles !== undefined) &&
        (candidate !== "routines" || source.routines !== undefined),
    ),
  );
  const agentsById = createMemo(() => new Map(source.agents.map((agent) => [agent.id, agent])));
  const normalizedQuery = createMemo(() => normalizedSearchText(query()));

  const messageSearch = createRemoteSearch(
    () => {
      const search = source.onSearchMessages;
      const value = normalizedQuery();
      const category = tab();
      if (!source.open || !search || !value || (category !== "all" && category !== "messages")) return null;
      return { search, query: value };
    },
    (hit) => `${hit.agentId}:${hit.message.id}`,
  );
  const fileSearch = createRemoteSearch(
    () => {
      const search = source.onSearchFiles;
      const value = normalizedQuery();
      const category = tab();
      if (!source.open || !search || (category === "all" ? !value : category !== "files")) return null;
      return { search, query: value };
    },
    (file) => `${file.agentId}:${file.messageId}:${file.id}`,
  );

  const agentItems = createMemo(() => indexed(source.agents.map((agent): AgentResult => ({ kind: "agent", agent }))));
  const channelItems = createMemo(() =>
    indexed((source.channels ?? []).map((channel): ChannelResult => ({ kind: "channel", channel }))),
  );
  const routineItems = createMemo(() =>
    indexed(
      (source.routines ?? []).map(
        (routine): RoutineResult => ({
          kind: "routine",
          routine,
          agent: routine.agentId ? agentsById().get(routine.agentId) : undefined,
        }),
      ),
    ),
  );
  const actionItems = createMemo(() =>
    indexed((source.actions ?? []).map((action): ActionResult => ({ kind: "action", action }))),
  );
  const messageItems = createMemo(() =>
    indexed(
      messageSearch.items().flatMap(({ agentId, message }): MessageResult[] => {
        const agent = agentsById().get(agentId);
        return agent && message.kind !== "thinking" && messagePreview(message)
          ? [{ kind: "message", agent, message }]
          : [];
      }),
    ),
  );
  const fileItems = createMemo(() =>
    indexed(
      fileSearch.items().flatMap((file): FileResult[] => {
        const agent = agentsById().get(file.agentId);
        return agent ? [{ kind: "file", agent, file }] : [];
      }),
    ),
  );

  const sections = createMemo<GlobalSearchSection[]>(() => {
    const value = normalizedQuery();
    const category = tab();
    const list = (key: SectionKey, items: GlobalSearchResult[]) => [section(key, items)];
    const remote = (search: RemoteSearch<unknown>, limit?: number) => ({
      limit,
      total: search.total(),
      more: search.hasMore() && search.total() === undefined,
    });
    let groups: GlobalSearchSection[];
    if (category === "agents") groups = list("agents", matchingAgents(agentItems(), value));
    else if (category === "channels") groups = list("channels", matchingGlobalSearch(channelItems(), value));
    else if (category === "messages")
      groups = [section("messages", value ? matchingGlobalSearch(messageItems(), value) : [], remote(messageSearch))];
    else if (category === "files")
      groups = [section("files", matchingGlobalSearch(fileItems(), value), remote(fileSearch))];
    else if (category === "routines") groups = list("routines", matchingGlobalSearch(routineItems(), value));
    else if (!value) {
      groups = [...list("agents", agentItems()), ...list("channels", channelItems())];
    } else {
      const actions = matchingGlobalSearch(actionItems(), value);
      const preview = { limit: ALL_SECTION_LIMIT };
      groups = [
        section("agents", matchingAgents(agentItems(), value), preview),
        section("channels", matchingGlobalSearch(channelItems(), value), preview),
        section("messages", matchingGlobalSearch(messageItems(), value), remote(messageSearch, ALL_SECTION_LIMIT)),
        section("files", matchingGlobalSearch(fileItems(), value), remote(fileSearch, ALL_SECTION_LIMIT)),
        section("routines", matchingGlobalSearch(routineItems(), value), preview),
        section(
          "actions",
          actions.filter((result) => result.action.group === "actions"),
        ),
        section(
          "settings",
          actions.filter((result) => result.action.group === "settings"),
        ),
      ];
    }
    return groups.filter((group) => group.items.length > 0);
  });
  const flatResults = createMemo(() => sections().flatMap((group) => group.items));
  const firstKey = createMemo(() => flatResults()[0]?.key);
  const routinesPending = () =>
    source.routinesLoading === true && (tab() === "routines" || (tab() === "all" && normalizedQuery() !== ""));
  const pending = () => messageSearch.pending() || fileSearch.pending() || routinesPending();
  const failed = () => messageSearch.failed() || fileSearch.failed();
  const retry = () => {
    messageSearch.retry();
    fileSearch.retry();
  };
  const nothingFound = createMemo<boolean>((previous) => {
    if (flatResults().length > 0 || failed()) return false;
    return pending() ? previous === true : true;
  });
  const searching = () => {
    const shown = new Set(sections().map((group) => group.key));
    return (
      (messageSearch.pending() && !shown.has("messages")) ||
      (fileSearch.pending() && !shown.has("files")) ||
      (routinesPending() && !shown.has("routines"))
    );
  };

  const loadMore = () => {
    if (tab() === "messages") return messageSearch.loadMore;
    if (tab() === "files") return fileSearch.loadMore;
    return undefined;
  };
  return {
    visibleTabs,
    normalizedQuery,
    sections,
    flatResults,
    firstKey,
    pending,
    failed,
    retry,
    nothingFound,
    searching,
    loadMore,
  };
}
