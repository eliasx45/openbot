import { AGENT_COMMAND_ID_PREFIX, type DraftAttachment } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import { Bot, File, Folder, Plug, type Puzzle, ShieldCheck, SquareSlash, Store, UsersRound } from "@openbot/ui";
import type {
  ComposerAgent,
  ComposerApp,
  ComposerBrowserTab,
  ComposerMcpServer,
  ComposerModel,
  ComposerSection,
  ComposerSkill,
  ComposerThread,
} from "../../data";
import type { TextValue } from "../../text";
import { browserDisplayUrl } from "../browser/browser-suggestions";

export interface PickerFrame {
  mount: HTMLElement | undefined;
  bottom: number;
}

export type PickerOption =
  | { type: "agent"; agent: ComposerAgent }
  | { type: "everyone" }
  | { type: "model"; model: ComposerModel }
  | { type: "skill"; skill: ComposerSkill; showSlug: boolean }
  | { type: "mcp"; server: ComposerMcpServer }
  | { type: "app"; app: ComposerApp }
  | { type: "attachment"; attachment: DraftAttachment }
  | { type: "tab"; tab: ComposerBrowserTab }
  | { type: "thread"; thread: ComposerThread; snippet?: string | undefined }
  | { type: "section"; section: ComposerSection };

export interface PickerSection {
  id: string;
  title: AppTextKey | null;
  options: PickerOption[];
}

export function pickerOptionKey(option: PickerOption): string {
  if (option.type === "agent") return `agent:${option.agent.id}`;
  if (option.type === "everyone") return "everyone";
  if (option.type === "model") return `model:${option.model.id}`;
  if (option.type === "skill") return `skill:${option.skill.skillId}`;
  if (option.type === "tab") return `tab:${option.tab.id}`;
  if (option.type === "thread") return `thread:${option.thread.id}`;
  if (option.type === "section") return `section:${option.section.id}`;
  if (option.type === "app") return `app:${option.app.id}`;
  return option.type === "mcp" ? `mcp:${option.server.id}` : `attachment:${option.attachment.id}`;
}

export function pickerOptionText(option: PickerOption, t: TextValue["t"]): string {
  if (option.type === "agent") return t("composer.picker.option.agent", { name: option.agent.name });
  if (option.type === "everyone") return t("composer.picker.everyone");
  if (option.type === "model") return `${option.model.name} ${option.model.providerName}`;
  if (option.type === "skill") {
    const name = option.showSlug ? `${option.skill.name} ${option.skill.slug}` : option.skill.name;
    const owners = skillOwnersText(option.skill, t);
    return t("composer.picker.option.skill", { name: owners ? `${name} ${owners}` : name });
  }
  if (option.type === "tab") return t("composer.picker.option.tab", { name: tabTitle(option.tab) });
  if (option.type === "thread") return t("composer.picker.option.thread", { name: option.thread.title });
  if (option.type === "section") return t("composer.picker.option.section", { name: option.section.name });
  if (option.type === "app") return t("marketplace.app.connectNamed", { name: option.app.name });
  return option.type === "mcp"
    ? t("composer.picker.option.mcp", { name: option.server.name })
    : t("composer.picker.option.file", { name: option.attachment.name });
}

export function pickerOptionName(option: PickerOption, t: TextValue["t"]): string {
  if (option.type === "agent") return option.agent.name;
  if (option.type === "everyone") return t("composer.picker.everyone");
  if (option.type === "model") return option.model.name;
  if (option.type === "skill") return option.skill.name;
  if (option.type === "tab") return tabTitle(option.tab);
  if (option.type === "thread") return option.thread.title;
  if (option.type === "section") return option.section.name;
  if (option.type === "app") return option.app.name;
  return option.type === "mcp" ? option.server.name : option.attachment.name;
}

/**
 * Fork (docs/fork/FEATURES.md, "`$` in channels"): the members of a channel that have the skill, as
 * "· Shelf, Boty"; undefined outside a channel.
 */
export function skillOwnersText(skill: ComposerSkill, t: TextValue["t"]): string | undefined {
  if (!skill.owners?.length) return undefined;
  return t("composer.picker.skillOwners", { names: skill.owners.map((owner) => owner.name).join(", ") });
}

export function pickerOptionDescription(
  option: PickerOption,
  t: TextValue["t"],
  format: TextValue["format"],
): string | undefined {
  if (option.type === "everyone") return t("composer.picker.everyoneDescription");
  if (option.type === "model") {
    if (option.model.accountLabel) return option.model.accountLabel;
    return option.model.model !== option.model.name ? option.model.model : undefined;
  }
  if (option.type === "attachment") return format.fileSize(option.attachment.size);
  if (option.type === "skill") return skillDescription(option.skill);
  if (option.type === "mcp") return mcpServerDescription(option.server);
  if (option.type === "tab") return browserDisplayUrl(option.tab.url) || undefined;
  if (option.type === "thread") return option.snippet ?? threadDetail(option.thread);
  if (option.type === "section") return option.section.detail?.trim() || undefined;
  if (option.type === "app") return option.app.description.trim() || undefined;
  return option.agent.description.trim() || option.agent.title.trim() || undefined;
}

export function tabTitle(tab: ComposerBrowserTab): string {
  return tab.title.trim() || browserDisplayUrl(tab.url) || tab.url;
}

function threadDetail(thread: ComposerThread): string | undefined {
  if (thread.state === "running") return thread.progress?.trim() || undefined;
  if (thread.outcome === "failed") return thread.error?.trim() || undefined;
  return undefined;
}

const THREAD_STATE_LABELS = {
  running: "conversation.tasks.state.running",
  queued: "conversation.tasks.state.queued",
  new: "conversation.tasks.state.new",
  completed: "conversation.tasks.state.completed",
  failed: "conversation.tasks.state.failed",
  interrupted: "conversation.tasks.state.interrupted",
} as const satisfies Record<string, AppTextKey>;

function threadStateLabel(thread: ComposerThread): keyof typeof THREAD_STATE_LABELS {
  if (thread.state === "running" || thread.state === "queued") return thread.state;
  return thread.outcome ?? "new";
}

export function referenceMatches(option: { tab: ComposerBrowserTab } | { thread: ComposerThread }, query: string) {
  if (!query) return true;
  const text = "tab" in option ? `${tabTitle(option.tab)} ${browserDisplayUrl(option.tab.url)}` : option.thread.title;
  return text.toLocaleLowerCase().includes(query);
}

function mcpServerDescription(server: ComposerMcpServer): string | undefined {
  const source = server.transport === "stdio" ? [server.command, ...server.args].join(" ") : server.url;
  return source.trim() || undefined;
}

/** The box the picker is drawn in (no layout read). */
export function pickerMount(editor: HTMLElement): HTMLElement | undefined {
  const wrap = editor.closest(".composer-wrap");
  return wrap instanceof HTMLElement && editor.closest(".composer") ? wrap : undefined;
}

export function measurePickerFrame(editor: HTMLElement): PickerFrame {
  const wrap = editor.closest(".composer-wrap");
  const composer = editor.closest(".composer");
  if (!(wrap instanceof HTMLElement) || !composer) return { mount: undefined, bottom: 0 };
  return { mount: wrap, bottom: wrap.getBoundingClientRect().bottom - composer.getBoundingClientRect().top };
}

export function pickerOptionBadge(
  option: PickerOption,
  t: TextValue["t"],
): { label: string; icon?: typeof Puzzle } | null {
  if (option.type === "tab") return null;
  if (option.type === "model") return { label: option.model.providerName };
  if (option.type === "section") return { label: t("composer.picker.badge.section"), icon: Folder };
  if (option.type === "thread") return { label: t(THREAD_STATE_LABELS[threadStateLabel(option.thread)]) };
  if (option.type === "agent") return { label: t("composer.picker.badge.agent"), icon: Bot };
  if (option.type === "everyone") return { label: t("composer.picker.badge.channel"), icon: UsersRound };
  if (option.type === "attachment") return { label: t("composer.picker.badge.file"), icon: File };
  if (option.type === "mcp") return { label: MCP_BADGE, icon: Plug };
  if (option.type === "app") return { label: t("marketplace.app.connect"), icon: Plug };
  // Fork: a built-in command of the agent's CLI (Claude Code's `/compact`), not a skill.
  if (option.skill.skillId.startsWith(AGENT_COMMAND_ID_PREFIX))
    return { label: t("composer.picker.badge.command"), icon: SquareSlash };

  switch (option.skill.origin ?? "marketplace") {
    case "local":
      return { label: t("composer.picker.badge.custom"), icon: Folder };
    case "managed":
      return { label: t("composer.picker.badge.system"), icon: ShieldCheck };
    case "workspace":
      return { label: t("composer.picker.badge.workspace"), icon: Folder };
    default:
      return { label: t("composer.picker.badge.marketplace"), icon: Store };
  }
}

const MCP_BADGE = "MCP";

export function appMatchRank(app: ComposerApp, query: string): number | null {
  const name = app.name.toLocaleLowerCase();
  if (name.startsWith(query)) return 0;
  if (name.split(/[\s\-_]+/u).some((word) => word.startsWith(query))) return 1;
  return name.includes(query) ? 2 : null;
}

export function skillMatchRank(skill: ComposerSkill, query: string): number | null {
  if (!query) return 0;
  const name = skill.name.toLocaleLowerCase();
  const slug = skill.slug.toLocaleLowerCase();
  if (name === query || slug === query) return 0;
  if (name.startsWith(query) || slug.startsWith(query)) return 1;
  if (name.split(/[\s\-_]+/u).some((word) => word.startsWith(query))) return 2;
  if (name.includes(query) || slug.includes(query)) return 3;
  return skill.description?.toLocaleLowerCase().includes(query) ? 4 : null;
}

function skillDescription(skill: ComposerSkill): string | undefined {
  const description = skill.description?.trim();
  return description || undefined;
}
