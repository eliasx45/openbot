import { ProviderLogo } from "@openbot/brand";
import { rankAgentMentions } from "@openbot/contracts/agent-mention-rank";
import { attachmentReferenceIds, expandAttachmentReferences } from "@openbot/contracts/attachment-references";
import {
  EVERYONE_MENTION,
  expandChatTagReferences,
  leadingAddress,
  serializeChatTagReference,
} from "@openbot/contracts/chat-tag-references";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { AGENT_COMMAND_ID_PREFIX, type DraftAttachment, isAgentProvider } from "@openbot/contracts/ipc";
import {
  AppWindow,
  ArrowRightToLine,
  Badge,
  Blocks,
  Button,
  Cpu,
  Folder,
  Listbox,
  Puzzle,
  Split,
  UsersRound,
} from "@openbot/ui";
import { usesTouchLayout } from "@openbot/ui/utils";
import { Dynamic, type JSX, Portal } from "@solidjs/web";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { normalizedSearchText, snippetAround } from "../../components/global-search-text";
import { plainTextDirectionOverride } from "../../content-direction";
import type {
  ComposerAgent,
  ComposerApp,
  ComposerBrowserTab,
  ComposerMcpServer,
  ComposerModel,
  ComposerSection,
  ComposerSkill,
  ComposerThread,
  ComposerThreadMessageMatch,
} from "../../data";
import { cancelFrameBatch, type FrameBatchJob, queueFrameBatch } from "../../frame-batch";
import { useText } from "../../text";
import { AgentAvatar } from "../agents/AgentAvatar";
import { PluginIcon } from "../marketplace/PluginIcon";
import { TaskComposerBadge } from "../planner/TaskComposerBadge";
import { AnchoredTooltip } from "./AnchoredTooltip";
import { AttachmentReferenceVisual } from "./AttachmentReference";
import {
  automaticMentionSpaceAtCaretBoundary,
  type ComposerPasteResult,
  type ComposerSelection,
  editorLineRange,
  editorText,
  editorTextOffset,
  indentListItems,
  insertLineBreak,
  insertPlainText,
  isEditCommandRunning,
  mentionTokenAtCaretBoundary,
  moveRangeOutOfText,
  placeCaretAtChildOffset,
  placeCaretAtEnd,
  placeSerializedCaret,
  rangeFromTextOffsets,
  readEditorSelection,
  restoreEditorSelection,
  serializedEditorSelection,
  serializeEditor,
  trackEditorIndex,
} from "./composer-dom";
import { shouldRestoreComposerFocus } from "./composer-focus";
import { filterComposerModels } from "./composer-model-options";
import {
  appMatchRank,
  measurePickerFrame,
  type PickerFrame,
  type PickerOption,
  type PickerSection,
  pickerMount,
  pickerOptionBadge,
  pickerOptionDescription,
  pickerOptionKey,
  pickerOptionName,
  pickerOptionText,
  referenceMatches,
  skillMatchRank,
  skillOwnersText,
} from "./composer-picker";
import {
  type AttachmentTokenActions,
  createAttachmentToken,
  createMcpToken,
  createMentionToken,
  createModelToken,
  createQuoteToken,
  createSectionToken,
  createSkillToken,
  createTabToken,
  createThreadToken,
  type EditorTagSources,
  MENTION_PATTERN,
  renderEditorValue,
  syncAttachmentTokens,
  syncMcpTokens,
  syncReferenceTokens,
  syncSkillTokens,
  truncateComposerValue,
} from "./composer-tokens";
import {
  matchParts,
  trackEnteringPickerRows,
  trackPickerHighlight,
  trackPickerScrollFades,
} from "./mention-picker-motion";
import { bindParagraphSelection } from "./paragraph-selection";
import { type SendShortcut, submitsOnEnter } from "./send-shortcut";

type PendingPaste = Promise<ComposerPasteResult | undefined> | undefined;
type PasteHandler<Payload> = (payload: Payload, selection: ComposerSelection) => PendingPaste;

interface ComposerEditorProps {
  agentId: string | undefined;
  agents: ComposerAgent[];
  skills?: ComposerSkill[] | undefined;
  mcpServers?: ComposerMcpServer[] | undefined;
  apps?: ComposerApp[] | undefined;
  onConnectApp?: ((appId: string) => void) | undefined;
  attachments?: DraftAttachment[] | undefined;
  browserTabs?: ComposerBrowserTab[] | undefined;
  threads?: ComposerThread[] | undefined;
  sections?: ComposerSection[] | undefined;
  models?: ComposerModel[] | undefined;
  onSearchThreads?: ((query: string) => Promise<ComposerThreadMessageMatch[]>) | undefined;
  onOpenTag?: ((kind: "tab" | "thread", id: string) => void) | undefined;
  value: string;
  placeholder: string;
  suggestion?: string | null | undefined;
  onDismissSuggestion?: (() => void) | undefined;
  ariaLabel: string;
  disabled: boolean;
  size?: "default" | "compact";
  focusRequest?: number | undefined;
  skillPickerRequest?: number;
  quoteRequest?: QuoteRequest | undefined;
  onOpenQuote?: ((messageId: string, text: string) => void) | undefined;
  skillsLoadFailed?: boolean | undefined;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  onSteer?: (() => void) | undefined;
  onQueue?: (() => void) | undefined;
  sendShortcut?: SendShortcut | undefined;
  onOpenAttachment?: ((attachment: DraftAttachment) => void) | undefined;
  onPasteFiles?: ((files: File[], selection: ComposerSelection, text?: string) => PendingPaste) | undefined;
  onPasteAttachments?: PasteHandler<DataTransfer>;
  onCopyAttachments?: (
    clipboard: DataTransfer,
    text: string,
    attachments: DraftAttachment[],
    remaining: string | undefined,
  ) => void;
  everyoneMention?: boolean | undefined;
  dictation?: { text: string; final: boolean };
}

export { insertAtSelection, insertPastedText } from "./composer-dom";
export type { ComposerPasteResult, ComposerSelection };

export interface QuoteRequest {
  id: number;
  messageId: string;
  text: string;
}

interface MentionContext {
  query: string;
  start: number;
  end: number;
  /** Fork (docs/fork/FEATURES.md #150): `/` at the start lists the commands. */
  trigger: "@" | "$" | "/";
}

/** Fork (docs/fork/FEATURES.md #150): `/task` is a command even before the skill list loads. */
const TASK_COMMAND: ComposerSkill = {
  skillId: `${AGENT_COMMAND_ID_PREFIX}task`,
  slug: "task",
  name: "task",
  state: "installed",
  enabled: true,
  origin: "workspace",
  description: "Add a planner task from this chat, no model call. /task fix pins tmr 3pm #client !high",
};

const DICTATION_INTERIM_WORDS = 2;

const EMPTY_TABS: ComposerBrowserTab[] = [];
const EMPTY_THREADS: ComposerThread[] = [];
const EMPTY_SECTIONS: ComposerSection[] = [];
const EMPTY_MODELS: ComposerModel[] = [];
const THREAD_SEARCH_MIN_QUERY = 3;
const THREAD_SEARCH_DELAY_MS = 150;
const THREAD_SEARCH_ROWS = 5;
const APP_ROWS = 3;
const SKILL_ROW_STEP = 200;
const PASTED_TEXT_FILE_NAME = "pasted-text.txt";
const OFFICE_CLIPBOARD_HTML_MARKER = "urn:schemas-microsoft-com:office";

const PICKER_EXIT_FALLBACK_MS = 300;

function sameReferenceIds(previous: ReadonlySet<string>, next: ReadonlySet<string>): boolean {
  if (previous.size !== next.size) return false;
  for (const id of previous) if (!next.has(id)) return false;
  return true;
}

function isOfficeTextPaste(clipboard: DataTransfer, files: File[]): boolean {
  return (
    files.every((file) => file.type.startsWith("image/")) &&
    clipboard.getData("text/plain").trim().length > 0 &&
    clipboard.getData("text/html").includes(OFFICE_CLIPBOARD_HTML_MARKER)
  );
}

function leavePicker(picker: HTMLElement, parent: HTMLElement): void {
  if (!parent.isConnected || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const copy = picker.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return;
  const scrollTop = picker.querySelector(".mention-picker-list")?.scrollTop ?? 0;
  copy.dataset.leaving = "";
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  for (const element of copy.querySelectorAll("[id]"))
    if (!(element instanceof SVGElement)) element.removeAttribute("id");
  parent.append(copy);
  const list = copy.querySelector(".mention-picker-list");
  if (list) list.scrollTop = scrollTop;
  const remove = () => copy.remove();
  copy.addEventListener("animationend", (event) => {
    if (event.target === copy) remove();
  });
  window.setTimeout(remove, PICKER_EXIT_FALLBACK_MS);
}

function PickerExit(props: { picker: () => HTMLElement | undefined }): JSX.Element {
  let parent: HTMLElement | null = null;
  queueMicrotask(() => {
    parent = props.picker()?.parentElement ?? null;
  });
  onCleanup(() => {
    const picker = props.picker();
    if (picker && parent) leavePicker(picker, parent);
  });
  return undefined;
}

export function expandComposerMentions(value: string): string {
  return value.replace(MENTION_PATTERN, (match, name: string, target: string) => {
    if (target.includes(":")) return match;
    return serializeChatTagReference("agent", name, target);
  });
}

export function ComposerEditor(props: ComposerEditorProps) {
  const { t, format, sourceText, resolve } = useText();
  const tokenText = createMemo(resolve);
  const [mention, setMention] = createSignal<MentionContext | null>(null);
  const [activeOption, setActiveOption] = createSignal(0);
  const [skillRows, setSkillRows] = createSignal(SKILL_ROW_STEP);
  const [requestedMentionStart, setRequestedMentionStart] = createSignal<number | null>(null);
  const [attachmentTooltip, setAttachmentTooltip] = createSignal<{
    anchor: HTMLElement;
    content: string;
  } | null>(null);
  const attachmentTooltipId = `composer-file-tooltip-${createUniqueId()}`;
  const pickerListId = `composer-picker-${createUniqueId()}`;
  const suggestionId = `composer-suggestion-${createUniqueId()}`;
  const pickerOptionId = (option: PickerOption) =>
    `${pickerListId}-${encodeURIComponent(JSON.stringify(pickerOptionKey(option)))}`;
  const [pickerFrame, setPickerFrame] = createSignal<PickerFrame>(
    { mount: undefined, bottom: 0 },
    { equals: (previous, next) => previous.mount === next.mount && previous.bottom === next.bottom },
  );
  const matchingAgents = createMemo(() => {
    const others = props.agents.filter((agent) => agent.id !== props.agentId);
    return rankAgentMentions(others, mention()?.query ?? "");
  });
  const matchesEveryone = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    if (!props.everyoneMention) return false;
    return (
      EVERYONE_MENTION.slice(1).startsWith(query) || t("composer.picker.everyone").toLocaleLowerCase().startsWith(query)
    );
  });
  const matchingAttachments = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    const referencedIds = attachmentReferenceIds(props.value);
    return (props.attachments ?? []).filter(
      (attachment) =>
        !referencedIds.has(attachment.id) && (!query || attachment.name.toLocaleLowerCase().includes(query)),
    );
  });
  const usableSkills = createMemo(() =>
    (props.skills ?? []).filter(
      (skill) => skill.state !== "needs-repair" && skill.enabled !== false && skill.problem === undefined,
    ),
  );
  const skillProblems = createMemo(() => {
    const context = mention();
    if (context?.trigger !== "$") return [];
    const query = context.query.trim().toLocaleLowerCase();
    return (props.skills ?? []).flatMap(({ problem, ...skill }) =>
      problem !== undefined && skill.enabled !== false && skillMatchRank(skill, query) !== null
        ? [{ name: skill.name, problem }]
        : [],
    );
  });
  const matchingSkills = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    const ranked = usableSkills().flatMap((skill) => {
      const rank = skillMatchRank(skill, query);
      return rank === null ? [] : [{ skill, rank }];
    });
    ranked.sort((left, right) => left.rank - right.rank);
    const nameCounts = new Map<string, number>();
    for (const { skill } of ranked) {
      const name = skill.name.toLocaleLowerCase();
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
    return ranked.map(({ skill }) => ({
      skill,
      showSlug: (nameCounts.get(skill.name.toLocaleLowerCase()) ?? 0) > 1,
    }));
  });
  const matchingMcpServers = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    return (props.mcpServers ?? []).filter(
      (server) => server.enabled && (!query || server.name.toLocaleLowerCase().includes(query)),
    );
  });
  const matchingApps = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    if (!query || !props.onConnectApp) return [];
    const ranked = (props.apps ?? []).flatMap((app) => {
      const rank = appMatchRank(app, query);
      return rank === null ? [] : [{ app, rank }];
    });
    ranked.sort((left, right) => left.rank - right.rank);
    return ranked.slice(0, APP_ROWS).map(({ app }) => app);
  });
  const browserTabs = () => props.browserTabs ?? EMPTY_TABS;
  const threads = () => props.threads ?? EMPTY_THREADS;
  const sections = () => props.sections ?? EMPTY_SECTIONS;
  const models = () => props.models ?? EMPTY_MODELS;
  const references = createMemo(
    () => ({
      tabIds: new Set(browserTabs().map((tab) => tab.id)),
      threadIds: new Set(threads().map((thread) => thread.id)),
      sectionIds: new Set(sections().map((section) => section.id)),
    }),
    {
      equals: (previous, next) =>
        sameReferenceIds(previous.tabIds, next.tabIds) &&
        sameReferenceIds(previous.threadIds, next.threadIds) &&
        sameReferenceIds(previous.sectionIds, next.sectionIds),
    },
  );
  const matchingTabs = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    return browserTabs().filter((tab) => referenceMatches({ tab }, query));
  });
  const matchingThreads = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    return threads().filter((thread) => referenceMatches({ thread }, query));
  });
  const matchingSections = createMemo(() => {
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    return sections().filter((section) => !query || section.name.toLocaleLowerCase().includes(query));
  });
  const matchingModels = createMemo(() => filterComposerModels(models(), mention()?.query ?? ""));
  const threadSearchQuery = createMemo(() => {
    const context = mention();
    const query = context?.trigger === "@" ? context.query.trim() : "";
    return query.length >= THREAD_SEARCH_MIN_QUERY ? query : "";
  });
  const [threadMessageMatches, setThreadMessageMatches] = createSignal<ComposerThreadMessageMatch[]>([]);
  let threadSearchRequest = 0;
  const hasListedThreads = createMemo(() => threads().length > 0);
  createEffect(
    () => ({ query: threadSearchQuery(), search: props.onSearchThreads, listed: hasListedThreads() }),
    ({ query, search, listed }) => {
      const request = ++threadSearchRequest;
      if (!query || !search || !listed) {
        setThreadMessageMatches([]);
        return;
      }
      const timer = setTimeout(() => {
        search(query).then(
          (matches) => {
            if (request === threadSearchRequest) setThreadMessageMatches(matches);
          },
          () => {
            if (request === threadSearchRequest) setThreadMessageMatches([]);
          },
        );
      }, THREAD_SEARCH_DELAY_MS);
      return () => clearTimeout(timer);
    },
  );
  const matchingThreadMessages = createMemo(() => {
    const query = threadSearchQuery();
    const needle = normalizedSearchText(query);
    if (!needle) return [];
    const titled = new Set(matchingThreads().map((thread) => thread.id));
    const listed = new Map(threads().map((thread) => [thread.id, thread]));
    const rows: { thread: ComposerThread; snippet: string }[] = [];
    for (const match of threadMessageMatches()) {
      if (rows.length === THREAD_SEARCH_ROWS) break;
      const thread = listed.get(match.threadId);
      if (!thread || titled.has(thread.id) || rows.some((row) => row.thread.id === thread.id)) continue;
      const text = threadMessagePreview(match.body);
      if (!normalizedSearchText(text).includes(needle)) continue;
      rows.push({ thread, snippet: snippetAround(text, query) });
    }
    return rows;
  });
  const matchingCommands = createMemo(() => {
    if (mention()?.trigger !== "/") return [];
    const query = mention()?.query.trim().toLocaleLowerCase() ?? "";
    const commands = usableSkills().filter((skill) => skill.skillId.startsWith(AGENT_COMMAND_ID_PREFIX));
    // `/task` first: it is the one this list is for; the agent's own commands follow.
    const all = [TASK_COMMAND, ...commands.filter((skill) => skill.name !== "task")];
    return all
      .filter((skill) => !query || skill.name.toLocaleLowerCase().startsWith(query))
      .map((skill) => ({ type: "skill" as const, skill, showSlug: false }));
  });
  const pickerSections = createMemo<PickerSection[]>(() => {
    const trigger = mention()?.trigger;
    if (trigger === "/")
      return [{ id: "commands", title: null, options: matchingCommands() }].filter(
        (section) => section.options.length > 0,
      );
    if (trigger === "$")
      return [
        {
          id: "skills",
          title: null,
          options: [
            ...matchingSkills().map((match) => ({ type: "skill" as const, ...match })),
            ...matchingMcpServers().map((server) => ({ type: "mcp" as const, server })),
          ].slice(0, skillRows()),
        },
      ].filter((section) => section.options.length > 0);
    if (trigger !== "@") return [];
    const sections: PickerSection[] = [
      {
        id: "agents",
        title: "composer.picker.section.agents",
        options: [
          ...matchingAgents().map((agent) => ({ type: "agent" as const, agent })),
          ...(matchesEveryone() ? [{ type: "everyone" as const }] : []),
        ],
      },
      {
        id: "models",
        title: "provider.settings.models",
        options: matchingModels().map((model) => ({ type: "model" as const, model })),
      },
      {
        id: "files",
        title: "composer.picker.section.files",
        options: matchingAttachments().map((attachment) => ({ type: "attachment" as const, attachment })),
      },
      {
        id: "tabs",
        title: "composer.picker.section.tabs",
        options: matchingTabs().map((tab) => ({ type: "tab" as const, tab })),
      },
      {
        id: "threads",
        title: "composer.picker.section.threads",
        options: matchingThreads().map((thread) => ({ type: "thread" as const, thread })),
      },
      {
        id: "messages",
        title: "composer.picker.section.messages",
        options: matchingThreadMessages().map((row) => ({ type: "thread" as const, ...row })),
      },
      {
        id: "sections",
        title: "composer.picker.section.sections",
        options: matchingSections().map((section) => ({ type: "section" as const, section })),
      },
      {
        id: "apps",
        title: "marketplace.tab.apps",
        options: matchingApps().map((app) => ({ type: "app" as const, app })),
      },
    ];
    return sections.filter((section) => section.options.length > 0);
  });
  const titledSections = () => (pickerSections().length > 1 ? pickerSections().length : 0);
  const matchingOptions = createMemo(() => pickerSections().flatMap((section) => section.options));
  const hasMoreSkillRows = () =>
    mention()?.trigger === "$" && matchingSkills().length + matchingMcpServers().length > skillRows();
  function showMoreSkillRows() {
    if (hasMoreSkillRows()) setSkillRows((rows) => rows + SKILL_ROW_STEP);
  }
  const activePickerKey = createMemo(() => {
    const option = matchingOptions()[activeOption()];
    return option ? pickerOptionKey(option) : undefined;
  });
  const activePickerValue = createMemo(() => {
    const key = activePickerKey();
    return key === undefined ? new Set<string>() : new Set([key]);
  });
  const pickerStatus = createMemo(() => {
    const context = mention();
    if (context?.trigger !== "$" || matchingOptions().length > 0 || skillProblems().length > 0) return null;
    if (requestedMentionStart() !== context.start && context.query.trim()) return null;
    if (usableSkills().length === 0)
      return t(props.skillsLoadFailed ? "composer.picker.skillsLoadFailed" : "composer.picker.noSkills");
    return t("composer.picker.noSkillMatch", { query: context.query.trim() });
  });
  const pickerOpen = createMemo(
    () => mention() !== null && (matchingOptions().length > 0 || pickerStatus() !== null || skillProblems().length > 0),
  );
  const activePickerOptionId = createMemo(() => {
    if (!pickerOpen() || pickerStatus() !== null) return undefined;
    const option = matchingOptions()[activeOption()];
    return option ? pickerOptionId(option) : undefined;
  });
  const pickerQuery = () => mention()?.query.trim() ?? "";
  const descriptionMatchQuery = (option: PickerOption) =>
    option.type === "tab" || option.type === "model" || (option.type === "thread" && option.snippet !== undefined)
      ? pickerQuery()
      : "";
  let keyMove = false;
  const takeKeyMove = () => {
    const moved = keyMove;
    keyMove = false;
    return moved;
  };
  let releasePickerList: (() => void) | undefined;
  let pickerList: HTMLElement | undefined;
  const bindPickerList = (list: HTMLElement) => {
    releasePickerList?.();
    pickerList = list;
    const stops = [
      trackPickerScrollFades(list),
      trackPickerHighlight(list, takeKeyMove),
      trackEnteringPickerRows(list),
      onScrollNearEnd(list, showMoreSkillRows),
    ];
    releasePickerList = () => {
      for (const stop of stops) stop();
    };
  };
  onCleanup(() => releasePickerList?.());
  let editor: HTMLDivElement | undefined;
  createEffect(activePickerOptionId, (optionId) => {
    if (optionId) editor?.setAttribute("aria-activedescendant", optionId);
    else editor?.removeAttribute("aria-activedescendant");
  });
  let pickerElement: HTMLDivElement | undefined;
  let lastAgentId: string | undefined;
  let lastAttachmentKey = "";
  let lastSkillKey = "";
  let lastMcpKey = "";
  let lastReferences: EditorTagSources["references"] | undefined;
  let lastTokenText: EditorTagSources["text"] | undefined;
  let lastEmittedValue = "";
  let lastFocusRequest = 0;
  let lastSkillPickerRequest = 0;
  let lastQuoteRequest = untrack(() => props.quoteRequest?.id ?? 0);
  let savedCaret: number | null = null;
  /**
   * Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the editor is scrolled away from
   * its top. A chat switch puts a draft at the top only then: writing `scrollTop` forced a layout of the whole
   * window in the click, before the new chat's rows were in, so the click laid the window out twice.
   */
  let editorScrolled = false;
  let isComposing = false;
  const [compositionRevision, setCompositionRevision] = createSignal(0);
  const attachmentTokenActions: AttachmentTokenActions = {
    tooltipId: attachmentTooltipId,
    open: (attachment, keepTooltip = false) => {
      if (!keepTooltip) setAttachmentTooltip(null);
      props.onOpenAttachment?.(attachment);
    },
    showTooltip: (anchor, content) => {
      const label = anchor.querySelector<HTMLElement>(".inline-file-reference-name");
      if (!label || label.scrollWidth <= label.clientWidth + 1) {
        setAttachmentTooltip(null);
        return;
      }
      setAttachmentTooltip({ anchor, content });
    },
    hideTooltip: (anchor) => {
      if (attachmentTooltip()?.anchor === anchor) setAttachmentTooltip(null);
    },
    remove: (token) => {
      setAttachmentTooltip(null);
      token.remove();
      emitValue();
      editor?.focus();
    },
  };

  // Fork (perf-typing): the tag sources' keys change rarely; a key press only changes the value.
  const attachmentKeyOf = createMemo(() =>
    (props.attachments ?? []).map((attachment) => `${attachment.id}:${attachment.name}`).join("|"),
  );
  const skillKeyOf = createMemo(() =>
    (props.skills ?? [])
      .map((skill) => `${skill.skillId}:${skill.name}:${skill.state}:${skill.enabled}:${skill.description ?? ""}`)
      .join("|"),
  );
  const mcpKeyOf = createMemo(() =>
    (props.mcpServers ?? []).map((server) => `${server.id}:${server.name}:${server.enabled}`).join("|"),
  );
  createEffect(
    () => ({
      compositionRevision: compositionRevision(),
      agentId: props.agentId,
      value: props.value,
      agents: props.agents,
      skills: props.skills ?? [],
      mcpServers: props.mcpServers ?? [],
      models: props.models ?? EMPTY_MODELS,
      attachments: props.attachments ?? [],
      references: references(),
      text: tokenText(),
      attachmentKey: attachmentKeyOf(),
      skillKey: skillKeyOf(),
      mcpKey: mcpKeyOf(),
      focusRequest: props.focusRequest ?? 0,
      skillPickerRequest: props.skillPickerRequest ?? 0,
      quoteRequest: props.quoteRequest,
      disabled: props.disabled,
    }),
    ({
      agentId,
      value,
      agents,
      skills,
      mcpServers,
      models,
      attachments,
      references,
      text,
      attachmentKey,
      skillKey,
      mcpKey,
      focusRequest,
      skillPickerRequest,
      quoteRequest,
      disabled,
    }) => {
      if (focusRequest < lastFocusRequest) lastFocusRequest = focusRequest;
      if (!editor || (isComposing && agentId === lastAgentId)) return;
      const draftChanged = agentId !== lastAgentId;
      const attachmentsChanged = attachmentKey !== lastAttachmentKey;
      const renderedAttachments = attachmentsChanged
        ? new Set(
            Array.from(
              editor.querySelectorAll<HTMLElement>("[data-attachment-reference-id]"),
              (token) => token.dataset.attachmentReferenceId,
            ),
          )
        : new Set<string | undefined>();
      const attachmentResolved =
        attachmentsChanged &&
        [...attachmentReferenceIds(value)].some(
          (id) => attachments.some((attachment) => attachment.id === id) && !renderedAttachments.has(id),
        );
      const contentChanged =
        draftChanged ||
        value !== lastEmittedValue ||
        attachmentResolved ||
        (text !== lastTokenText && value.includes("@["));
      const skillsChanged = skillKey !== lastSkillKey;
      const mcpChanged = mcpKey !== lastMcpKey;
      const referencesChanged = references !== lastReferences;
      const tagsChange =
        (attachmentsChanged && renderedAttachments.size > 0) ||
        (skillsChanged && editor.querySelector("[data-skill-id]") !== null) ||
        (mcpChanged && editor.querySelector("[data-mcp-id]") !== null) ||
        (referencesChanged && editor.querySelector("[data-tab-id], [data-thread-id], [data-section-id]") !== null);
      const editorChanges = contentChanged || tagsChange;
      const selection =
        editorChanges && !draftChanged && editor.ownerDocument.activeElement === editor
          ? readEditorSelection(editor)
          : null;
      const scrollTop = draftChanged ? 0 : editorChanges ? editor.scrollTop : null;
      const focusRequested = focusRequest > lastFocusRequest;
      if (draftChanged) savedCaret = null;
      if (contentChanged) {
        lastAgentId = agentId;
        lastEmittedValue = value;
        setAttachmentTooltip(null);
        renderEditorValue(
          editor,
          value,
          { agents, skills, mcpServers, models, attachments, references, text },
          attachmentTokenActions,
        );
        setMention(null);
      } else {
        if (attachmentsChanged) syncAttachmentTokens(editor, attachments, attachmentTokenActions, text);
        if (skillsChanged) syncSkillTokens(editor, skills, text.t);
        if (mcpChanged) syncMcpTokens(editor, mcpServers, text.t);
        if (referencesChanged) syncReferenceTokens(editor, references, text.t);
      }
      if (selection) {
        restoreEditorSelection(editor, selection);
        scheduleCaretScroll();
      }
      if (scrollTop !== null && (scrollTop !== 0 || editorScrolled)) editor.scrollTop = scrollTop;
      lastAttachmentKey = attachmentKey;
      lastSkillKey = skillKey;
      lastMcpKey = mcpKey;
      lastReferences = references;
      lastTokenText = text;
      if (focusRequested) {
        lastFocusRequest = focusRequest;
        const draftSelection = contentChanged ? null : readEditorSelection(editor);
        editor.focus({ preventScroll: true });
        if (!draftSelection || draftSelection.anchor === draftSelection.focus) placeCaretAtEnd(editor);
        scheduleCaretScroll();
      }
      if (skillPickerRequest > lastSkillPickerRequest) {
        lastSkillPickerRequest = skillPickerRequest;
        openSkillPicker();
      }
      if (quoteRequest && quoteRequest.id > lastQuoteRequest && !disabled) {
        lastQuoteRequest = quoteRequest.id;
        insertQuote(quoteRequest.messageId, quoteRequest.text, text.t);
      }
    },
  );

  const dictationWords = createMemo(() => props.dictation?.text.trim().split(/\s+/u).filter(Boolean) ?? []);
  const dictating = () => dictationWords().length > 0;
  let dictationView: HTMLDivElement | undefined;
  let dictationDraft: HTMLDivElement | undefined;
  createEffect(
    () => ({
      shown: dictating(),
      value: props.value,
      agents: props.agents,
      skills: props.skills ?? [],
      mcpServers: props.mcpServers ?? [],
      models: props.models ?? EMPTY_MODELS,
      attachments: props.attachments ?? [],
      references: references(),
      text: tokenText(),
    }),
    ({ shown, value, ...sources }) => {
      if (!shown || !dictationDraft) return;
      renderEditorValue(dictationDraft, value, sources, attachmentTokenActions);
      if (value.endsWith("\n")) dictationDraft.lastChild?.remove();
    },
  );
  createEffect(dictationWords, () => {
    if (dictationView) dictationView.scrollTop = dictationView.scrollHeight;
  });

  onSettled(() => {
    const view = editor?.ownerDocument.defaultView;
    if (!view) return;
    let focusInFrame = false;
    const noteFrameFocus = () => {
      focusInFrame = view.document.activeElement instanceof view.HTMLIFrameElement;
    };
    const restoreFocus = () => {
      if (focusInFrame || usesTouchLayout()) return;
      if (editor && shouldRestoreComposerFocus(editor)) {
        editor.focus({ preventScroll: true });
        scheduleCaretScroll();
      }
    };
    view.addEventListener("blur", noteFrameFocus);
    view.addEventListener("focus", restoreFocus);
    return () => {
      view.removeEventListener("blur", noteFrameFocus);
      view.removeEventListener("focus", restoreFocus);
    };
  });

  let caretFrame: number | undefined;
  function scheduleCaretScroll() {
    const view = editor?.ownerDocument.defaultView;
    if (!view || caretFrame !== undefined) return;
    caretFrame = view.requestAnimationFrame(() => {
      caretFrame = undefined;
      if (!editor || editor.ownerDocument.activeElement !== editor) return;
      const text = editorText(editor);
      if (text.length === 0) return;
      const selection = readEditorSelection(editor);
      if (!selection) return;
      const range = rangeFromTextOffsets(editor, selection.focus, selection.focus);
      if (!range) return;
      const trailingLine =
        selection.focus === text.length && text.endsWith("\n") && editor.lastChild instanceof HTMLBRElement
          ? editor.lastChild
          : null;
      const rect = trailingLine?.getBoundingClientRect() ?? range.getClientRects?.()[0];
      if (!rect?.height || !editor.offsetHeight) return;
      const box = editor.getBoundingClientRect();
      const scale = box.height / editor.offsetHeight;
      if (rect.top < box.top) editor.scrollTop += Math.floor((rect.top - box.top) / scale);
      else if (rect.bottom > box.bottom) editor.scrollTop += Math.ceil((rect.bottom - box.bottom) / scale);
    });
  }

  onSettled(() => {
    if (!editor) return;
    const document = editor.ownerDocument;
    const view = document.defaultView;
    const selectionChanged = () => {
      if (editor && document.activeElement === editor) savedCaret = readEditorSelection(editor)?.focus ?? savedCaret;
      if (mention()) updateMention();
    };
    document.addEventListener("selectionchange", selectionChanged);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleCaretScroll);
    observer?.observe(editor);
    const releaseIndex = trackEditorIndex(editor);
    return () => {
      releaseIndex();
      document.removeEventListener("selectionchange", selectionChanged);
      observer?.disconnect();
      if (caretFrame !== undefined) view?.cancelAnimationFrame(caretFrame);
    };
  });

  function tagSources(): EditorTagSources {
    return {
      agents: props.agents,
      skills: props.skills ?? [],
      mcpServers: props.mcpServers ?? [],
      models: props.models ?? EMPTY_MODELS,
      attachments: props.attachments ?? [],
      references: references(),
      text: tokenText(),
    };
  }

  function emitValue() {
    if (!editor) return;
    let value = serializeEditor(editor);
    if (value.length > INPUT_LIMITS.messageText) {
      value = truncateComposerValue(value, INPUT_LIMITS.messageText);
      setAttachmentTooltip(null);
      renderEditorValue(editor, value, tagSources(), attachmentTokenActions);
      placeCaretAtEnd(editor);
    }
    lastEmittedValue = value;
    props.onValueChange(value);
    scheduleCaretScroll();
  }

  function handleBeforeInput(event: InputEvent) {
    if (!editor || props.disabled || isComposing || event.isComposing || isEditCommandRunning()) return;
    const lineBreak = event.inputType === "insertLineBreak" || event.inputType === "insertParagraph";
    if (!lineBreak && (event.inputType !== "insertText" || !event.data)) return;
    event.preventDefault();
    if (lineBreak) insertLineBreak(editor);
    else if (event.data) {
      const caret = caretAfterReplacement(editor, event.data);
      insertPlainText(editor, event.data);
      if (caret !== null) restoreEditorSelection(editor, { anchor: caret, focus: caret });
    }
    emitValue();
    savedCaret = readEditorSelection(editor)?.focus ?? savedCaret;
    updateMention();
  }

  function caretAfterReplacement(editor: HTMLDivElement, text: string): number | null {
    if (savedCaret === null) return null;
    const selection = readEditorSelection(editor);
    if (!selection) return null;
    const start = Math.min(selection.anchor, selection.focus);
    const end = Math.max(selection.anchor, selection.focus);
    if (start === end || savedCaret <= end) return null;
    return savedCaret + text.length - (end - start);
  }

  function mentionAtSelection(): MentionContext | null {
    if (!editor) return null;
    const selection = readEditorSelection(editor);
    if (!selection || selection.anchor !== selection.focus) return null;
    const beforeCaret = editorText(editor).slice(0, selection.focus);
    const command = beforeCaret.match(/^\/([a-z-]{0,24})$/iu);
    if (command) return { query: command[1] ?? "", start: 0, end: beforeCaret.length, trigger: "/" };
    const match = beforeCaret.match(/(?:^|\s)([@$])([^@$\n\uFFFC]{0,60})$/u);
    if (!match) return null;
    const trigger = match[1] === "$" ? "$" : "@";
    const query = match[2] ?? "";
    return { query, start: beforeCaret.length - query.length - 1, end: beforeCaret.length, trigger };
  }

  /**
   * Fork (perf-typing): where the picker sits is read in the frame, with the frame's own layout; reading it in
   * the key laid the whole window out once more on every key typed after `@`, `$` or `/`.
   */
  const pickerFrameJob: FrameBatchJob = {
    read: () => {
      if (!editor?.isConnected || !untrack(mention)) return undefined;
      const frame = measurePickerFrame(editor);
      return () => setPickerFrame(frame);
    },
  };
  onCleanup(() => cancelFrameBatch(pickerFrameJob));
  function placePicker() {
    if (!editor) return;
    const mount = pickerMount(editor);
    const shown = untrack(pickerFrame);
    if (mount !== shown.mount) setPickerFrame({ mount, bottom: shown.bottom });
    queueFrameBatch(pickerFrameJob);
  }

  function updateMention() {
    const next = mentionAtSelection();
    const current = mention();
    if (next && editor) placePicker();
    if (
      current?.start === next?.start &&
      current?.end === next?.end &&
      current?.query === next?.query &&
      current?.trigger === next?.trigger
    )
      return;
    setMention(next);
    setActiveOption(0);
    setSkillRows(SKILL_ROW_STEP);
    if (pickerList) pickerList.scrollTop = 0;
  }

  function openSkillPicker() {
    if (!editor || props.disabled) return;
    editor.focus();
    ensureEditorSelection();
    const selection = window.getSelection();
    if (!selection?.rangeCount) return;
    if (!selection.isCollapsed) selection.collapseToEnd();
    const beforeCaret = editorText(editor).slice(
      0,
      editorTextOffset(editor, selection.anchorNode ?? editor, selection.anchorOffset),
    );
    const separator = beforeCaret && !/\s$/u.test(beforeCaret) ? " " : "";
    insertPlainText(editor, `${separator}$`);
    setRequestedMentionStart(beforeCaret.length + separator.length);
    emitValue();
    updateMention();
  }

  function insertOption(option: PickerOption) {
    const context = mention();
    if (!editor || !context) return;
    const range = rangeFromTextOffsets(editor, context.start, context.end);
    if (!range) return;
    range.deleteContents();
    // Fork (docs/fork/FEATURES.md #150): a command picked after `/` is plain `/name ` text, as if typed.
    const command = context.trigger === "/" && option.type === "skill" ? option.skill.name : null;
    if (option.type === "app") {
      setMention(null);
      emitValue();
      props.onConnectApp?.(option.app.id);
      return;
    }
    const token =
      command !== null
        ? document.createTextNode(`/${command}`)
        : option.type === "agent"
          ? createMentionToken(option.agent, t)
          : option.type === "everyone"
            ? document.createTextNode(EVERYONE_MENTION)
            : option.type === "model"
              ? createModelToken(option.model, t)
              : option.type === "skill"
                ? createSkillToken(option.skill, t)
                : option.type === "mcp"
                  ? createMcpToken(option.server, t)
                  : option.type === "tab"
                    ? createTabToken(option.tab, t)
                    : option.type === "thread"
                      ? createThreadToken(option.thread, t)
                      : option.type === "section"
                        ? createSectionToken(option.section, t)
                        : createAttachmentToken(option.attachment, attachmentTokenActions, { t, format });
    const trailingSpace = document.createTextNode(" ");
    range.insertNode(trailingSpace);
    range.insertNode(token);
    if (option.type === "skill" && command === null) addressSkillOwner(option.skill);
    const selection = window.getSelection();
    range.setStartAfter(trailingSpace);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
    setMention(null);
    emitValue();
    editor.focus();
  }

  /**
   * Fork (docs/fork/FEATURES.md, "`$` in channels"): a channel skill that one member has also
   * addresses that member, so the channel gives the message to it only. A channel reads only the
   * mentions at the start of a message as its address, so the mention goes first.
   */
  function addressSkillOwner(skill: ComposerSkill) {
    const owner = skill.owners?.length === 1 ? skill.owners[0] : undefined;
    if (!editor || !owner) return;
    if (leadingAddress(serializeEditor(editor)).mentions.some((mention) => mention.id === owner.id)) return;
    const space = document.createTextNode(" ");
    editor.insertBefore(space, editor.firstChild);
    editor.insertBefore(createMentionToken(owner, t), space);
  }

  function insertQuote(messageId: string, text: string, translate: EditorTagSources["text"]["t"]) {
    if (!editor || props.disabled) return;
    editor.focus({ preventScroll: true });
    const value = editorText(editor);
    const offset = savedCaret !== null && savedCaret <= value.length ? savedCaret : value.length;
    const range = rangeFromTextOffsets(editor, offset, offset);
    if (!range) return;
    moveRangeOutOfText(range);
    const trailingSpace = document.createTextNode(" ");
    range.insertNode(trailingSpace);
    range.insertNode(createQuoteToken(messageId, text, translate));
    const beforeCaret = value.slice(0, offset);
    if (beforeCaret && !/\s$/u.test(beforeCaret)) range.insertNode(document.createTextNode(" "));
    range.setStart(trailingSpace, trailingSpace.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    setMention(null);
    emitValue();
    scheduleCaretScroll();
  }

  function handleEditorClick(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null;
    const reference = target?.closest<HTMLElement>(".reference-chip[data-tab-id], .reference-chip[data-thread-id]");
    const tabId = reference?.dataset.tabId;
    const threadId = reference?.dataset.threadId;
    if (reference && props.onOpenTag && (tabId || threadId)) {
      if (tabId) props.onOpenTag("tab", tabId);
      else if (threadId) props.onOpenTag("thread", threadId);
      return;
    }
    const quote = target?.closest<HTMLElement>("[data-quote-message-id]") ?? null;
    const messageId = quote?.dataset.quoteMessageId;
    if (messageId && props.onOpenQuote) {
      props.onOpenQuote(messageId, quote.dataset.quoteText ?? "");
      return;
    }
    updateMention();
  }

  function ensureEditorSelection() {
    if (!editor) return;
    if (!readEditorSelection(editor)) placeCaretAtEnd(editor);
  }

  function moveActiveOption(delta: number, optionCount: number) {
    keyMove = true;
    setActiveOption((current) => {
      const next = (current + delta + optionCount) % optionCount;
      const option = matchingOptions()[next];
      if (option) {
        const id = pickerOptionId(option);
        queueMicrotask(() =>
          editor?.ownerDocument.getElementById(id)?.scrollIntoView({ block: "nearest", behavior: "instant" }),
        );
      }
      return next;
    });
  }

  let enterPickedMention = false;

  function handleMentionPickerKeyDown(event: KeyboardEvent): boolean {
    const context = mention();
    if (!context) return false;
    const current = mentionAtSelection();
    if (!current || current.start !== context.start || current.end !== context.end || current.query !== context.query) {
      setMention(null);
      return false;
    }
    if (event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    const options = matchingOptions();
    if (event.key === "Escape") {
      event.preventDefault();
      setMention(null);
      return true;
    }
    if (options.length === 0) return false;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActiveOption(1, options.length);
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActiveOption(-1, options.length);
      return true;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      event.preventDefault();
      const option = options[activeOption()];
      if (option) insertOption(option);
      if (event.key === "Enter") enterPickedMention = true;
      return true;
    }
    return false;
  }

  function isHeldEnterAfterMention(event: KeyboardEvent): boolean {
    if (event.key !== "Enter" || !enterPickedMention) return false;
    if (event.repeat) return true;
    enterPickedMention = false;
    return false;
  }

  function removeAdjacentMention(key: "Backspace" | "Delete"): boolean {
    if (!editor) return false;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range?.collapsed || !editor.contains(range.commonAncestorContainer)) return false;
    const token = mentionTokenAtCaretBoundary(editor, range, key);
    if (!token) return false;

    const tokenParent = token.parentNode;
    if (!tokenParent) return false;
    const caretOffset = Array.from(tokenParent.childNodes).indexOf(token);
    token.remove();
    setMention(null);
    emitValue();
    editor.focus();
    placeCaretAtChildOffset(tokenParent, Math.min(caretOffset, tokenParent.childNodes.length));
    return true;
  }

  function removeAutomaticMentionSpace(): boolean {
    if (!editor) return false;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range?.collapsed || !editor.contains(range.commonAncestorContainer)) return false;
    const boundary = automaticMentionSpaceAtCaretBoundary(editor, range);
    if (!boundary) return false;

    boundary.text.deleteData(boundary.offset - 1, 1);
    if (!boundary.text.data) boundary.text.remove();
    const tokenParent = boundary.token.parentNode;
    if (!tokenParent) return false;
    const caretOffset = Array.from(tokenParent.childNodes).indexOf(boundary.token) + 1;
    setMention(null);
    emitValue();
    editor.focus();
    placeCaretAtChildOffset(tokenParent, caretOffset);
    return true;
  }

  function shownSuggestion(): string | null {
    const suggestion = props.suggestion?.trim();
    return suggestion && !props.disabled && !props.value && !dictating() && (props.attachments?.length ?? 0) === 0
      ? suggestion
      : null;
  }

  function acceptSuggestion(suggestion: string) {
    if (!editor) return;
    setAttachmentTooltip(null);
    renderEditorValue(editor, suggestion, tagSources(), attachmentTokenActions);
    editor.focus({ preventScroll: true });
    placeCaretAtEnd(editor);
    emitValue();
    updateMention();
  }

  function acceptShownSuggestion() {
    const suggestion = shownSuggestion();
    if (suggestion) acceptSuggestion(suggestion);
  }

  function handleSuggestionKeyDown(event: KeyboardEvent): boolean {
    const suggestion = shownSuggestion();
    if (!suggestion || mention() || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
    if (event.key === "Tab" || event.key === "ArrowRight") {
      event.preventDefault();
      acceptSuggestion(suggestion);
      return true;
    }
    if (event.key === "Escape" && props.onDismissSuggestion) {
      event.preventDefault();
      event.stopPropagation();
      props.onDismissSuggestion();
      return true;
    }
    return false;
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (props.disabled) return;
    if (isComposing || event.isComposing || event.keyCode === 229 || event.key === "Process") return;
    if (isHeldEnterAfterMention(event)) {
      event.preventDefault();
      return;
    }
    if (handleMentionPickerKeyDown(event)) return;
    if (handleSuggestionKeyDown(event)) return;
    if (
      event.key === "Tab" &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      editor &&
      indentListItems(editor, event.shiftKey ? "out" : "in")
    ) {
      event.preventDefault();
      emitValue();
      updateMention();
      return;
    }
    if (event.key === "Tab" && props.onSteer && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      props.onSteer();
      return;
    }
    if (event.key === "Backspace" && removeAutomaticMentionSpace()) {
      event.preventDefault();
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && removeAdjacentMention(event.key)) {
      event.preventDefault();
      return;
    }
    ensureEditorSelection();

    if (event.key === "Backspace" && removeTrailingLineBreak()) {
      event.preventDefault();
      return;
    }

    if (event.key.toLocaleLowerCase() === "a" && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      event.preventDefault();
      if (!editor) return;
      const range = document.createRange();
      range.selectNodeContents(editor);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return;
    }

    if (event.key !== "Enter") return;
    event.preventDefault();
    if (
      (props.sendShortcut ?? "enter") === "enter" &&
      props.onQueue &&
      (event.metaKey || event.ctrlKey) &&
      !event.altKey
    ) {
      props.onQueue();
      return;
    }
    if (submitsOnEnter(event, props.sendShortcut)) {
      props.onSubmit();
    } else if (editor) {
      insertLineBreak(editor);
      emitValue();
      updateMention();
    }
  }

  function removeTrailingLineBreak(): boolean {
    if (!editor) return false;
    const value = editorText(editor);
    const selection = readEditorSelection(editor);
    if (!value.endsWith("\n") || !selection || selection.anchor !== value.length || selection.focus !== value.length)
      return false;
    const range = rangeFromTextOffsets(editor, value.length - 1, value.length);
    if (!range) return false;
    const nativeSelection = window.getSelection();
    nativeSelection?.removeAllRanges();
    nativeSelection?.addRange(range);
    insertPlainText(editor, "");
    emitValue();
    updateMention();
    return true;
  }

  function handlePaste(event: ClipboardEvent) {
    event.preventDefault();
    if (!editor || props.disabled) return;

    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const selection = serializedEditorSelection(editor);
    const paste = (pending: PendingPaste) => {
      event.stopPropagation();
      if (pending && editor) void restorePasteCaret(pending, editor, props.agentId);
    };
    const fragment = props.onPasteAttachments?.(clipboard, selection);
    if (fragment) return paste(fragment);
    const files =
      clipboard.files.length > 0
        ? Array.from(clipboard.files)
        : Array.from(clipboard.items).flatMap((item) => {
            const file = item.kind === "file" ? item.getAsFile() : null;
            return file ? [file] : [];
          });
    if (files.length > 0 && !isOfficeTextPaste(clipboard, files)) {
      if (props.onPasteFiles) paste(props.onPasteFiles(files, selection));
      return;
    }
    if (files.length > 0) event.stopPropagation();

    const pastedText = clipboard.getData("text/plain");
    const normalized = pastedText.replace(/\r\n?/g, "\n");
    const text = normalized.slice(0, INPUT_LIMITS.messageText);
    if (!text) return;
    if (normalized.length > INPUT_LIMITS.pastedText && props.onPasteFiles) {
      const file = new File([pastedText], PASTED_TEXT_FILE_NAME, { type: "text/plain" });
      paste(props.onPasteFiles([file], selection, text));
      return;
    }

    insertPlainText(editor, text);
    emitValue();
    updateMention();
  }

  async function restorePasteCaret(
    pending: NonNullable<PendingPaste>,
    destination: HTMLDivElement,
    agent: string | undefined,
  ) {
    const inserted = await pending;
    if (!inserted) return;
    onSettled(() => {
      if (destination !== editor || !destination.isConnected || destination.ownerDocument.activeElement !== destination)
        return;
      if (agent !== props.agentId || inserted.value !== props.value) return;
      placeSerializedCaret(destination, inserted.caret);
      scheduleCaretScroll();
    });
  }

  function copySelection(event: ClipboardEvent) {
    const copy = props.onCopyAttachments;
    const clipboard = event.clipboardData;
    if (!copy || !clipboard || !editor || !props.attachments?.length) return;
    const { start, end } = serializedEditorSelection(editor);
    if (start === end) return;
    const body = serializeEditor(editor);
    const selected = body.slice(start, end);
    const referenced = attachmentReferenceIds(selected);
    const files =
      start === 0 && end === body.length
        ? props.attachments.slice()
        : props.attachments.filter(({ id }) => referenced.has(id));
    if (!files.length) return;
    event.preventDefault();
    if (event.type === "cut" && !props.disabled) {
      insertPlainText(editor, "");
      emitValue();
      updateMention();
      copy(clipboard, selected, files, serializeEditor(editor));
    } else {
      copy(clipboard, selected, files, undefined);
    }
  }

  // Fork (perf-typing): a row is drawn once per option and kept while the query changes (Kobalte drew every row
  // again on each key, avatars included); what changes reads the node.
  function pickerSectionRow(section: Accessor<PickerSection>): JSX.Element {
    return (
      <Show when={titledSections() > 0 ? section().title : null}>
        {(title) => (
          <Listbox.Section class="mention-picker-section">
            <span>{t(title())}</span>
            <span class="mention-picker-section-count">{section().options.length}</span>
          </Listbox.Section>
        )}
      </Show>
    );
  }

  function pickerItemRow(node: Accessor<PickerNodeValue>, option: Accessor<PickerOption>) {
    // The key, and so the option's type, is the row's for good; its data follows the node.
    const key = untrack(() => node().key);
    const kind = untrack(() => option().type);
    const optionIndex = () => matchingOptions().findIndex((candidate) => pickerOptionKey(candidate) === key);
    const badge = createMemo(() => pickerOptionBadge(option(), t));
    return (
      <Listbox.Item
        item={node()}
        id={pickerOptionId(option())}
        data-option-key={key}
        data-filtering={pickerQuery() ? "" : undefined}
        aria-label={pickerOptionText(option(), t)}
        class={[
          "mention-picker-option",
          {
            "mention-picker-file-option": kind === "attachment",
            "mention-picker-option-active": activeOption() === optionIndex(),
          },
        ]}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onMouseEnter={() => {
          keyMove = false;
          setActiveOption(optionIndex());
        }}
      >
        {kind === "agent" ? (
          <Show when={optionAgent(option())}>{(agent) => <AgentAvatar agent={agent()} />}</Show>
        ) : kind === "everyone" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <UsersRound />
          </span>
        ) : kind === "model" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <Show when={optionModelProvider(option())} fallback={<Cpu />}>
              {(provider) => <ProviderLogo provider={provider()} class="mention-picker-provider-logo" />}
            </Show>
          </span>
        ) : kind === "skill" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <Puzzle />
          </span>
        ) : kind === "mcp" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <Blocks />
          </span>
        ) : kind === "app" ? (
          <span class="mention-picker-skill-icon mention-picker-app-icon" aria-hidden="true">
            <Show when={optionApp(option())}>
              {(app) => (
                <Show when={app().mark} fallback={<PluginIcon iconUrl={app().iconUrl} />}>
                  {(mark) => mark()()}
                </Show>
              )}
            </Show>
          </span>
        ) : kind === "tab" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <AppWindow />
          </span>
        ) : kind === "thread" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <Split />
          </span>
        ) : kind === "section" ? (
          <span class="mention-picker-skill-icon" aria-hidden="true">
            <Folder />
          </span>
        ) : (
          <Show when={optionAttachment(option())}>
            {(attachment) => <AttachmentReferenceVisual name={attachment().name} />}
          </Show>
        )}
        <strong>
          <MatchedText text={pickerOptionName(option(), t)} query={pickerQuery()} />
        </strong>
        <Show when={optionSlug(option())}>{(slug) => <span class="mention-picker-slug">{slug()}</span>}</Show>
        <Show when={optionSkillOwners(option(), t)}>
          {(owners) => <span class="mention-picker-slug">{owners()}</span>}
        </Show>
        <Show when={pickerOptionDescription(option(), t, format)}>
          {(description) => (
            <span class="mention-picker-description">
              <MatchedText text={description()} query={descriptionMatchQuery(option())} />
            </span>
          )}
        </Show>
        <Show when={badge()}>
          {(shown) => (
            <Badge class="mention-picker-badge" variant="ghost">
              <Show when={shown().icon}>{(icon) => <Dynamic component={icon()} aria-hidden="true" />}</Show>
              {shown().label}
            </Badge>
          )}
        </Show>
      </Listbox.Item>
    );
  }

  return (
    <div class="composer-editor-root" data-size={props.size ?? "default"} data-dictating={dictating() ? "" : undefined}>
      <Show when={!props.value && !dictating()}>
        <Show
          when={shownSuggestion()}
          fallback={
            <span class="composer-editor-placeholder" aria-hidden="true">
              {props.placeholder}
            </span>
          }
        >
          <span class="composer-editor-placeholder composer-editor-suggestion">
            <span class="composer-editor-suggestion-text" aria-hidden="true">
              {shownSuggestion()}
            </span>
            <Button
              variant="outline"
              size="xs"
              class="composer-editor-suggestion-key"
              tabindex={-1}
              aria-label={t("composer.suggestion.use")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={acceptShownSuggestion}
            >
              <ArrowRightToLine aria-hidden="true" />
              <span aria-hidden="true">{t("composer.suggestion.key")}</span>
            </Button>
            <span id={suggestionId} hidden>
              {t("composer.suggestion.description", { text: shownSuggestion() ?? "" })}
            </span>
          </span>
        </Show>
      </Show>
      {/* biome-ignore lint/a11y/useSemanticElements: contenteditable is required for inline agent chips. */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2 uses the lowercase tabindex DOM attribute. */}
      <div
        ref={(element) => {
          editor = element;
          bindParagraphSelection(element, (_target, caret) =>
            props.disabled || isComposing ? null : editorLineRange(element, caret),
          );
        }}
        class="composer-editor-surface"
        data-open-tag={props.onOpenTag ? "" : undefined}
        data-open-quote={props.onOpenQuote ? "" : undefined}
        dir={plainTextDirectionOverride(props.value)}
        contenteditable={props.disabled ? "false" : "true"}
        role="textbox"
        tabindex={props.disabled ? -1 : 0}
        aria-label={props.ariaLabel}
        aria-disabled={props.disabled ? "true" : "false"}
        aria-multiline="true"
        aria-autocomplete={props.disabled ? undefined : "list"}
        aria-haspopup={props.disabled ? undefined : "listbox"}
        aria-controls={activePickerOptionId() ? pickerListId : undefined}
        aria-keyshortcuts={props.onSteer || shownSuggestion() ? "Tab" : undefined}
        aria-describedby={shownSuggestion() ? suggestionId : undefined}
        spellcheck="true"
        data-cuelume-type=""
        onFocus={ensureEditorSelection}
        onScroll={(event) => {
          editorScrolled = event.currentTarget.scrollTop > 0;
        }}
        onInput={() => {
          // Fork (perf-typing): an edit the composer makes itself (execCommand inside a key or paste handler)
          // fires this input in the middle of that handler, which emits the value right after it.
          if (isEditCommandRunning()) return;
          emitValue();
          updateMention();
        }}
        onClick={handleEditorClick}
        onKeyDown={handleKeyDown}
        onBeforeInput={handleBeforeInput}
        onCompositionStart={() => {
          isComposing = true;
        }}
        onCompositionEnd={() => {
          isComposing = false;
          setCompositionRevision((revision) => revision + 1);
        }}
        onPaste={handlePaste}
        onCopy={copySelection}
        onCut={copySelection}
        onBlur={() => {
          isComposing = false;
          window.setTimeout(() => {
            const ownerDocument = editor?.ownerDocument;
            if (!ownerDocument?.hasFocus() || ownerDocument.activeElement !== editor) setMention(null);
          }, 100);
        }}
      />
      <Show when={dictating()}>
        <div
          ref={(element) => (dictationView = element)}
          class="composer-editor-surface composer-dictation"
          data-final={props.dictation?.final ? "" : undefined}
          onPointerDown={(event) => {
            event.preventDefault();
            if (!editor) return;
            editor.focus({ preventScroll: true });
            placeCaretAtEnd(editor);
          }}
        >
          <div
            ref={(element) => (dictationDraft = element)}
            class="composer-dictation-draft"
            aria-hidden="true"
            inert
          />
          <span aria-live="polite">
            {props.value && !/\s$/u.test(props.value) ? " " : ""}
            <For each={dictationWords()}>
              {(word, index) => (
                <span
                  class="composer-dictation-word"
                  data-interim={
                    props.dictation?.final || index() >= dictationWords().length - DICTATION_INTERIM_WORDS
                      ? ""
                      : undefined
                  }
                >
                  {index() === 0 ? word : ` ${word}`}
                </span>
              )}
            </For>
          </span>
          <span class="composer-dictation-caret" aria-hidden="true" />
        </div>
      </Show>
      <Show when={pickerOpen()}>
        <Portal mount={pickerFrame().mount ?? document.body}>
          <div
            ref={(element) => {
              pickerElement = element;
            }}
            class="mention-picker"
            style={{
              "--mention-picker-bottom": `${pickerFrame().bottom}px`,
              "--mention-picker-rows": pickerStatus() === null ? matchingOptions().length : 1,
              "--mention-picker-sections": pickerStatus() === null ? titledSections() : 0,
            }}
          >
            <PickerExit picker={() => pickerElement} />
            <Show when={pickerStatus()}>
              {(status) => (
                <p class="mention-picker-status" role="status">
                  {status()}
                </p>
              )}
            </Show>
            <Show when={pickerStatus() === null && matchingOptions().length > 0}>
              <Listbox.Root<PickerOption, PickerSection>
                as="div"
                id={pickerListId}
                ref={bindPickerList}
                class="mention-picker-list"
                aria-label={t(
                  mention()?.trigger === "$" ? "composer.picker.skillLabel" : "composer.picker.mentionLabel",
                )}
                options={pickerSections()}
                optionGroupChildren="options"
                optionValue={pickerOptionKey}
                optionTextValue={(option) => pickerOptionText(option, t)}
                selectionMode="single"
                disallowEmptySelection={true}
                allowDuplicateSelectionEvents={true}
                shouldUseVirtualFocus={true}
                shouldFocusOnHover={true}
                shouldSelectOnPressUp={true}
                value={activePickerValue()}
                onChange={(keys) => {
                  const key = keys.values().next().value;
                  const option = matchingOptions().find((candidate) => pickerOptionKey(candidate) === key);
                  if (option) insertOption(option);
                }}
                virtualized={true}
              >
                {(collection) => (
                  <PickerRows
                    nodes={collection()}
                    activeKey={activePickerKey()}
                    renderSection={pickerSectionRow}
                    renderItem={pickerItemRow}
                  />
                )}
              </Listbox.Root>
            </Show>
            <Show when={skillProblems().length > 0}>
              <div class="mention-picker-problems" role="status">
                <For each={skillProblems().slice(0, SKILL_ROW_STEP)}>
                  {(skill) => (
                    <p class="mention-picker-skill-problem">
                      {t("composer.picker.skillProblem", {
                        name: skill.name,
                        problem: sourceText(skill.problem),
                      })}
                    </p>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Portal>
      </Show>
      <TaskComposerBadge value={props.value} />
      <Show when={attachmentTooltip()}>
        {(activeTooltip) => (
          <AnchoredTooltip id={attachmentTooltipId} anchor={activeTooltip().anchor} content={activeTooltip().content} />
        )}
      </Show>
    </div>
  );
}

function optionApp(option: PickerOption) {
  return option.type === "app" ? option.app : undefined;
}
function optionAgent(option: PickerOption): ComposerAgent | undefined {
  return option.type === "agent" ? option.agent : undefined;
}

function optionModelProvider(option: PickerOption) {
  return option.type === "model" && isAgentProvider(option.model.provider) ? option.model.provider : undefined;
}

function optionAttachment(option: PickerOption): DraftAttachment | undefined {
  return option.type === "attachment" ? option.attachment : undefined;
}

function optionSlug(option: PickerOption): string | undefined {
  return option.type === "skill" && option.showSlug ? option.skill.slug : undefined;
}

function optionSkillOwners(option: PickerOption, t: ReturnType<typeof useText>["t"]): string | undefined {
  return option.type === "skill" ? skillOwnersText(option.skill, t) : undefined;
}

/** Rows a picker draws in the key that opens it or adds them; the rest follow once that frame is painted. */
export const PICKER_FIRST_ROWS = 10;

interface PickerNode {
  key: string;
  type: string;
}

/**
 * Fork (perf-typing): the rows of a picker list, keyed by option, so a key that filters the list keeps the rows
 * that still match (Kobalte's own list drew every row again). A key that brings many new rows (`@` opens 40)
 * draws the first ones at once and the others after the frame is painted, unless the active row is one of them.
 */
export function budgetPickerRows<Node extends PickerNode>(
  nodes: readonly Node[],
  drawn: ReadonlySet<string>,
  budget: number,
  activeKey: string | undefined,
): readonly Node[] {
  let added = 0;
  const shown = nodes.filter((node) => drawn.has(node.key) || added++ < budget);
  if (activeKey !== undefined && !shown.some((node) => node.key === activeKey)) return nodes;
  return shown;
}

function isPickerSection(value: PickerOption | PickerSection): value is PickerSection {
  return "options" in value;
}

/** A node of Kobalte's collection: its `rawValue` is a picker section or option. */
type PickerNodeValue = Parameters<typeof Listbox.Item>[0]["item"];

function PickerRows(props: {
  nodes: Iterable<PickerNodeValue>;
  activeKey: string | undefined;
  renderSection: (section: Accessor<PickerSection>) => JSX.Element;
  renderItem: (node: Accessor<PickerNodeValue>, option: Accessor<PickerOption>) => JSX.Element;
}): JSX.Element {
  const nodes = createMemo(() => [...props.nodes]);
  const [complete, setComplete] = createSignal<readonly PickerNodeValue[] | undefined>();
  let drawn: ReadonlySet<string> = new Set();
  const rows = createMemo(() => {
    const all = nodes();
    const shown = complete() === all ? all : budgetPickerRows(all, drawn, PICKER_FIRST_ROWS, props.activeKey);
    drawn = new Set(shown.map((node) => node.key));
    return shown;
  });
  createEffect(rows, (shown) => {
    const all = untrack(nodes);
    if (shown.length >= all.length) return;
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => setComplete(() => all), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  });
  return (
    <For each={rows()} keyed={(node) => node.key}>
      {(node) =>
        untrack(() => {
          const first: PickerOption | PickerSection = node().rawValue;
          if (isPickerSection(first)) {
            let section = first;
            return props.renderSection(() => {
              const value: PickerOption | PickerSection = node().rawValue;
              if (isPickerSection(value)) section = value;
              return section;
            });
          }
          let option = first;
          return props.renderItem(node, () => {
            const value: PickerOption | PickerSection = node().rawValue;
            if (!isPickerSection(value)) option = value;
            return option;
          });
        })
      }
    </For>
  );
}
function onScrollNearEnd(list: HTMLElement, showMore: () => void): () => void {
  const check = () => {
    if (list.scrollHeight - list.scrollTop < 3 * list.clientHeight) showMore();
  };
  list.addEventListener("scroll", check, { passive: true });
  return () => list.removeEventListener("scroll", check);
}

function threadMessagePreview(body: string): string {
  return expandAttachmentReferences(
    expandChatTagReferences(body, (reference) => (reference.kind === "quote" ? `“${reference.name}”` : undefined)),
  )
    .trim()
    .replace(/\s+/g, " ");
}

function MatchedText(props: { text: string; query: string }) {
  return (
    <For each={matchParts(props.text, props.query)}>
      {(part) => (part.match ? <mark class="mention-picker-match">{part.text}</mark> : part.text)}
    </For>
  );
}
