import { Badge, Button, badgeVariants, Clock3, Lock, Popover, Spinner, UsersRound } from "@openbot/ui";
import { ProviderModelPicker } from "@openbot/ui/components/ProviderModelPicker";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentAvatar } from "@openbot/ui/features/agents/AgentAvatar";
import { agentAccessLockLabel } from "@openbot/ui/features/agents/agent-access";
import { RemoteDesktopIcon } from "@openbot/ui/features/conversation/ConversationIcons";
import { PinnedMessages, type PinnedMessagesProps } from "@openbot/ui/features/conversation/PinnedMessages";
import { TabShape } from "@openbot/ui/features/conversation/TabShape";
import { useText } from "@openbot/ui/text";
import type { ComponentProps, JSX } from "@solidjs/web";
import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { modelPickerFit } from "./model-picker-fit";

export interface ConversationHeaderProps {
  agent: AgentProfile | null | undefined;
  title?: JSX.Element | undefined;
  modelPicker: ComponentProps<typeof ProviderModelPicker>;
  pendingModel?: ConversationHeaderPendingModel | undefined;
  switchingModel?: boolean | undefined;
  onSettingsIntent: () => void;
  onOpenSettings: () => void;
  onOpenChat?: (() => void) | undefined;
  remoteControl?: ConversationHeaderRemoteControl | undefined;
  pinnedMessages?: PinnedMessagesProps | undefined;
  threads?: JSX.Element | undefined;
  titleSelected?: boolean | undefined;
  /** Fork (docs/fork/FEATURES.md #134): the team board of a lead agent. */
  team?: ConversationHeaderTeam | undefined;
}

/** Fork (docs/fork/FEATURES.md #134): the header button of a lead's team board. */
export interface ConversationHeaderTeam {
  teammates: number;
  working: number;
  attention: number;
  open: boolean;
  onToggle: () => void;
}

export interface ConversationHeaderPendingModel {
  running: string;
  next: string;
  /**
   * Fork: the side thread whose turn holds a queued change, when the agent's own chat runs none. The
   * badge names it and opens it, where the user answers or stops the turn.
   */
  waitsFor?: { title: string; onOpen: () => void } | undefined;
  waitsForThreads?: boolean | undefined;
  onKeepRunning?: (() => void) | undefined;
}

function PendingModelBadge(props: { change: ConversationHeaderPendingModel }) {
  const { t } = useText();
  const detail = () => t("conversation.header.modelNextTurnDetail", props.change);
  return (
    <Badge variant="info-light" class="conversation-model-pending" role="status" title={detail()}>
      <Clock3 aria-hidden="true" />
      {t("conversation.header.modelNextTurn")}
      <span class="sr-only">{detail()}</span>
    </Badge>
  );
}

function ThreadsHoldModel(props: { change: ConversationHeaderPendingModel }) {
  const { t } = useText();
  const [open, setOpen] = createSignal(false);
  const keep = () => {
    setOpen(false);
    props.change.onKeepRunning?.();
  };
  return (
    <Popover.Root open={open()} onOpenChange={setOpen} placement="bottom-end" gutter={6}>
      <Popover.Trigger
        class={`${badgeVariants({ variant: "info-light" })} conversation-model-pending conversation-model-wait-trigger`}
      >
        <Clock3 aria-hidden="true" />
        {t("conversation.header.modelAfterThreads")}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content class="ui-popover-menu-surface conversation-model-wait">
          <Popover.Description class="conversation-model-wait-detail">
            {t("conversation.header.modelAfterThreadsDetail", props.change)}
          </Popover.Description>
          <Show when={props.change.onKeepRunning}>
            <Button variant="outline" size="sm" type="button" onClick={keep}>
              {t("conversation.header.modelKeepRunning", props.change)}
            </Button>
          </Show>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface ConversationHeaderRemoteControl {
  enabled: boolean;
  active: boolean;
  visible: boolean;
  onOpen: (trigger: HTMLButtonElement) => void;
}

const AGENT_TITLE_MIN_EM = 4;

function AgentTitle(props: { title: string }) {
  let room: HTMLSpanElement | undefined;
  let title: HTMLSpanElement | undefined;
  let schedule: (() => void) | undefined;
  createEffect(
    () => props.title,
    () => schedule?.(),
  );
  onSettled(() => {
    const header = room?.closest(".conversation-header");
    if (!room || !header) return;
    let frame = 0;
    schedule = () => {
      if (frame === 0)
        frame = requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
    };
    const observed = new Set<Element>();
    const observer = new ResizeObserver(schedule);
    const measure = () => {
      if (!room) return;
      for (const part of observed) {
        if (!part.isConnected) {
          observer.unobserve(part);
          observed.delete(part);
        }
      }
      for (const part of header.querySelectorAll(
        ".conversation-title, .conversation-heading-group, .conversation-header-actions, .agent-threads-header",
      )) {
        if (observed.has(part)) continue;
        observer.observe(part);
        observed.add(part);
      }
      if (room.hasAttribute("data-hidden")) room.removeAttribute("data-hidden");
      const cut = title ? title.scrollWidth > title.clientWidth : false;
      if (!cut) return;
      const style = getComputedStyle(room);
      if (style.display === "none") return;
      const minimum = AGENT_TITLE_MIN_EM * (Number.parseFloat(style.fontSize) || 12);
      if (room.getBoundingClientRect().width < minimum) room.setAttribute("data-hidden", "");
    };
    observer.observe(room);
    observer.observe(header);
    schedule();
    return () => {
      schedule = undefined;
      observed.clear();
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  });
  return (
    <span ref={room} class="conversation-agent-title-room">
      <span ref={title} class="conversation-agent-title" dir="auto">
        {props.title}
      </span>
    </span>
  );
}

function fitHeaderPicker(header: HTMLElement) {
  const parts = () =>
    header.querySelectorAll<HTMLElement>(
      ":scope > .conversation-heading-group, :scope > .conversation-header-actions, :scope > .conversation-header-actions > *",
    );
  const overflows = () => [...parts()].some((part) => part.scrollWidth - part.clientWidth > 1);
  const picker = modelPickerFit(header, overflows, () => measure());
  const observed = new Set<Element>();
  const observe = (part: Element) => {
    if (observed.has(part)) return;
    observer.observe(part);
    observed.add(part);
  };
  const measure = () => {
    for (const part of observed) {
      if (!part.isConnected) {
        observer.unobserve(part);
        observed.delete(part);
      }
    }
    for (const part of parts()) observe(part);
    const row = header.querySelector(":scope > .conversation-heading-group > .agent-threads-header");
    if (row) observe(row);
    if (header.querySelector('.agent-threads-tabs, .agent-threads-header:not([data-mode="tabs"])')) return;
    if (header.querySelector(".provider-model-trigger")) picker.fit();
    else if (header.dataset.modelFit !== undefined) delete header.dataset.modelFit;
  };
  const observer = new ResizeObserver(measure);
  observer.observe(header);
  measure();
  return () => {
    observed.clear();
    observer.disconnect();
    picker.stop();
  };
}

export function ConversationHeader(props: ConversationHeaderProps) {
  const { t } = useText();
  const titleTab = () => (props.titleSelected === undefined ? undefined : "");
  const titleSelected = () => (props.titleSelected ? "" : undefined);
  const titleRoom = () => Boolean(props.agent?.title.trim());
  let header: HTMLElement | undefined;
  onSettled(() => (header ? fitHeaderPicker(header) : undefined));
  return (
    <header ref={header} class="window-drag conversation-header" data-title-room={titleRoom() ? "" : undefined}>
      <div class="conversation-heading-group">
        <Show when={props.agent} fallback={props.title}>
          {(agent) => (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              class="conversation-title no-drag"
              data-tab={titleTab()}
              data-selected={titleSelected()}
              data-title-room={titleRoom() ? "" : undefined}
              aria-label={props.onOpenChat ? t("conversation.header.mainChat") : t("conversation.header.settings")}
              onPointerEnter={() => props.onOpenChat || props.onSettingsIntent()}
              onFocus={() => props.onOpenChat || props.onSettingsIntent()}
              onClick={() => (props.onOpenChat ?? props.onOpenSettings)()}
            >
              <Show when={agent().id} keyed>
                {(_id) => <AgentAvatar agent={agent()} transition="cut" />}
              </Show>
              <h1 class="conversation-title-heading conversation-agent-heading" dir="auto">
                <span class="conversation-agent-name">{agent().name}</span>
                <Show when={agent().title.trim()}>{(title) => <AgentTitle title={title()} />}</Show>
              </h1>
            </Button>
          )}
        </Show>
        <Show when={props.agent && agentAccessLockLabel(props.agent, t)}>
          {(label) => (
            <span class="conversation-access-lock" role="img" aria-label={label()} title={label()}>
              <Lock aria-hidden="true" />
            </span>
          )}
        </Show>
        {props.threads}
      </div>
      <div class="conversation-header-actions no-drag">
        <Show when={props.agent && props.switchingModel}>
          <Badge variant="info-light" class="conversation-model-pending" role="status">
            <Spinner size="sm" />
            {t("conversation.header.modelSwitching")}
          </Badge>
        </Show>
        <Show when={props.agent && props.pendingModel}>
          {(change) => {
            return (
              <Show
                when={change().waitsFor}
                fallback={
                  <Show when={change().waitsForThreads} fallback={<PendingModelBadge change={change()} />}>
                    <ThreadsHoldModel change={change()} />
                  </Show>
                }
              >
                {(waiting) => {
                  const waitDetail = () =>
                    t("conversation.header.modelWaitsForThreadDetail", { ...change(), thread: waiting().title });
                  return (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      class="conversation-model-pending"
                      title={waitDetail()}
                      aria-label={waitDetail()}
                      onClick={() => waiting().onOpen()}
                    >
                      <Clock3 aria-hidden="true" />
                      <span dir="auto">
                        {t("conversation.header.modelWaitsForThread", { thread: waiting().title })}
                      </span>
                    </Button>
                  );
                }}
              </Show>
            );
          }}
        </Show>
        <Show when={props.agent}>
          <ProviderModelPicker {...props.modelPicker} />
        </Show>
        <Show when={props.remoteControl}>
          {(control) => (
            <Button
              variant="ghost"
              type="button"
              class="header-panel-toggle remote-desktop-button"
              aria-label={t(control().active ? "conversation.header.resumeRemote" : "conversation.header.openRemote")}
              aria-expanded={control().visible ? "true" : "false"}
              disabled={!control().enabled}
              onClick={(event) => control().onOpen(event.currentTarget)}
              data-cuelume-tap="open"
            >
              <RemoteDesktopIcon />
              <Show when={control().active}>
                <span class="remote-desktop-button-dot" aria-hidden="true" />
              </Show>
            </Button>
          )}
        </Show>
        <Show when={props.team}>
          {(team) => {
            const label = () =>
              [
                t("conversation.team.headerLabel", { count: team().teammates }),
                ...(team().working > 0 ? [t("conversation.team.working", { count: team().working })] : []),
                ...(team().attention > 0 ? [t("conversation.team.attention", { count: team().attention })] : []),
              ].join(", ");
            return (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                class="header-panel-toggle team-board-toggle"
                aria-label={label()}
                title={label()}
                aria-expanded={team().open ? "true" : "false"}
                data-cuelume-tap={team().open ? "close" : "open"}
                onClick={() => team().onToggle()}
              >
                <UsersRound aria-hidden="true" class="size-[14px]" />
                <span aria-hidden="true">{team().teammates}</span>
                <Show when={team().attention > 0}>
                  <span class="team-board-toggle-dot" aria-hidden="true" />
                </Show>
              </Button>
            );
          }}
        </Show>
        <Show when={props.pinnedMessages}>{(pins) => <PinnedMessages {...pins()} />}</Show>
      </div>
      <Show when={(props.agent || props.title) && titleTab() !== undefined}>
        <TabShape
          selected='.conversation-title[data-tab][data-selected], .agent-threads-tab[aria-selected="true"], .agent-threads-switcher'
          sized=".conversation-title, .agent-threads-tabs, .agent-threads-tab, .agent-threads-switcher"
          scroller=".agent-threads-tabs"
        />
      </Show>
    </header>
  );
}
