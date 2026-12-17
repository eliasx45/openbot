import {
  Archive,
  buttonVariants,
  ChevronDown,
  ChevronRight,
  ContextMenu,
  DropdownMenu,
  MessageCirclePlus,
} from "@openbot/ui";
import { createScrollFades } from "@openbot/ui/components/createScrollFades";
import { sidebarMessageTime } from "@openbot/ui/features/sidebar/sidebar-filtering";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import { ThreadArchiveItems } from "./ThreadArchiveItems";
import { ThreadModelBadge } from "./ThreadModelBadge";
import { ThreadStatusMark, ThreadStatusText, ThreadTabIcon, threadAttention } from "./ThreadStatusMark";
import { ThreadTabMenuItems } from "./ThreadTabMenuItems";
import { ThreadTitle } from "./ThreadTitle";
import {
  type ThreadHeaderProps,
  type ThreadItem,
  type ThreadRowMode,
  type ThreadStem,
  threadBusy,
} from "./thread-types";

export function ThreadStemMark(props: { stem: ThreadStem }) {
  return (
    <span class="agent-threads-menu-stem" aria-hidden="true">
      <For each={props.stem.through}>
        {(line) => <span class={["agent-threads-stem-rail", line && "agent-threads-stem-line"]} />}
      </For>
      <span class={["agent-threads-stem-elbow", props.stem.last && "agent-threads-stem-last"]} />
    </span>
  );
}

/**
 * Fork #195: a row of the thread list. Right-click gives the tab's Archive / Delete; on hover, a thread that is not
 * busy shows an archive icon in place of its time. The context menu sits inside the item, so the item stays the
 * dropdown's own.
 */
function ThreadMenuRow(props: { thread: ThreadItem; header: ThreadHeaderProps }) {
  const { format, t } = useText();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const side = () => props.thread.kind === "side";
  const hasMenu = () => side() && (props.header.onArchive !== undefined || props.header.onDelete !== undefined);
  const archive = () => (side() && !threadBusy(props.thread.status) ? props.header.onArchive : undefined);
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  // The context menu is a portal, but Solid bubbles its events through the component tree, so they would reach
  // this dropdown item: its pointermove takes focus and Enter would open the thread. Its events end at its content.
  const keep = (event: Event) => event.stopPropagation();
  // On the way to the context menu the pointer crosses dropdown rows, and each takes focus as it is hovered. The
  // context menu stays open through that; a click outside or Escape still closes it.
  const stayOpen = (event: Event) => event.preventDefault();
  // Archive / Delete in this menu close the thread list too (it is the context menu's parent menu). The list's
  // exit plays on a copy taken as it unmounts, so the row goes after that: else the fading list shrinks first.
  let rowElement: HTMLDivElement | undefined;
  const setRowElement = (element: HTMLDivElement) => {
    rowElement = element;
  };
  const afterList = (action: ((id: string) => void) | undefined) =>
    action &&
    ((id: string) => {
      const list = rowElement?.closest<HTMLElement>(".agent-threads-menu");
      const started = performance.now();
      const run = () => {
        if (list?.isConnected && performance.now() - started < 600) requestAnimationFrame(run);
        else action(id);
      };
      requestAnimationFrame(run);
    });
  const row = (): JSX.Element => (
    <>
      <Show when={props.thread.stem}>{(stem) => <ThreadStemMark stem={stem()} />}</Show>
      <ThreadTitle class="agent-threads-menu-title" title={props.thread.title} naming={props.thread.naming} />
      <ThreadModelBadge provider={props.thread.provider} model={props.thread.model} compact />
      <ThreadStatusMark status={props.thread.status} unread={props.thread.unread} />
      <span class="agent-threads-menu-trailing ui-menu-trailing">
        <span class="agent-threads-menu-time">{sidebarMessageTime(props.thread.updatedAt, format)}</span>
        <Show when={archive()}>
          {(onArchive) => (
            <span
              class="agent-threads-menu-archive"
              aria-hidden="true"
              title={t("conversation.threads.archive")}
              onPointerDown={stop}
              onPointerUp={stop}
              onMouseDown={stop}
              onClick={(event) => {
                stop(event);
                // The row holds focus while hovered and is about to go: hand focus to the list, or the list
                // would put it on its first item and light that up.
                const list = event.currentTarget.closest<HTMLElement>(".agent-threads-menu");
                list?.focus({ preventScroll: true });
                onArchive()(props.thread.id);
              }}
            >
              <Archive />
            </span>
          )}
        </Show>
      </span>
    </>
  );
  return (
    <DropdownMenu.Item
      class="agent-threads-menu-item"
      aria-current={props.thread.id === props.header.activeId ? "true" : undefined}
      data-menu-open={menuOpen() ? "" : undefined}
      onSelectAfterClose={() => props.header.onOpen(props.thread.id)}
    >
      <Show when={hasMenu()} fallback={row()}>
        <ContextMenu.Root modal={false} onOpenChange={setMenuOpen}>
          <ContextMenu.Trigger ref={setRowElement} class="agent-threads-menu-row">
            {row()}
          </ContextMenu.Trigger>
          <ContextMenu.Portal>
            <ContextMenu.Content
              class="agent-context-menu agent-threads-row-menu"
              aria-label={t("conversation.threads.actions")}
              onPointerDown={keep}
              onPointerUp={keep}
              onPointerMove={keep}
              onMouseDown={keep}
              onClick={keep}
              onKeyDown={keep}
              onFocusIn={keep}
              onFocusOut={keep}
              onFocusOutside={stayOpen}
            >
              <ThreadArchiveItems
                thread={props.thread}
                onArchive={afterList(props.header.onArchive)}
                onDelete={afterList(props.header.onDelete)}
              />
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      </Show>
    </DropdownMenu.Item>
  );
}

function ThreadMenuList(props: ThreadHeaderProps) {
  const fades = createScrollFades();
  onSettled(() => fades.stop);
  return (
    <div class={["agent-threads-menu-list", fades.classes()]} ref={fades.bind} onScroll={fades.measure}>
      <For each={props.threads}>{(thread) => <ThreadMenuRow thread={thread} header={props} />}</For>
    </div>
  );
}

function isContextMenuKey(event: KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

function ThreadMenuTrigger(
  props: ThreadHeaderProps & { mode: ThreadRowMode; onActions: (clientX: number, clientY: number) => void },
) {
  const { t } = useText();
  const active = () => props.tabs.find((thread) => thread.id === props.activeId);
  const switcher = () => (props.mode === "compact" ? active() : undefined);
  const unreadInMenu = () =>
    props.threads.some(
      (thread) =>
        (thread.unread ?? 0) > 0 &&
        thread.id !== props.activeId &&
        (props.mode !== "tabs" || !props.tabs.some((tab) => tab.id === thread.id)),
    );
  const allLabel = () => t(unreadInMenu() ? "conversation.threads.allUnread" : "conversation.threads.all");
  return (
    <Show
      when={switcher()}
      fallback={
        <DropdownMenu.Trigger
          class={buttonVariants({
            variant: "ghost",
            size: "icon-sm",
            class: "agent-threads-icon-button agent-threads-menu-button no-drag",
          })}
          aria-label={allLabel()}
          title={allLabel()}
        >
          <ChevronDown aria-hidden="true" />
          <Show when={unreadInMenu()}>
            <span class="agent-threads-menu-unread" aria-hidden="true" />
          </Show>
        </DropdownMenu.Trigger>
      }
    >
      {(thread) => (
        <DropdownMenu.Trigger
          class={buttonVariants({ variant: "ghost", size: "sm", class: "agent-threads-switcher no-drag" })}
          data-attention={threadAttention(thread().status)}
          title={thread().title}
          aria-label={t("conversation.threads.current", { title: thread().title })}
          aria-description={unreadInMenu() ? t("conversation.threads.allUnread") : undefined}
          aria-keyshortcuts="Shift+F10"
          onContextMenu={(event: MouseEvent) => {
            event.preventDefault();
            props.onActions(event.clientX, event.clientY);
          }}
          onKeyDown={(event: KeyboardEvent & { currentTarget: HTMLElement }) => {
            if (!isContextMenuKey(event)) return;
            event.preventDefault();
            const bounds = event.currentTarget.getBoundingClientRect();
            props.onActions(bounds.left, bounds.bottom);
          }}
        >
          <span class="agent-threads-switcher-icon" aria-hidden="true">
            <ThreadTabIcon status={thread().status} />
          </span>
          <ThreadTitle class="agent-threads-tab-title" title={thread().title} naming={thread().naming} />
          <ThreadStatusText status={thread().status} />
          <ChevronDown class="agent-threads-switcher-chevron" aria-hidden="true" />
          <Show when={unreadInMenu()}>
            <span class="agent-threads-menu-unread" aria-hidden="true" />
          </Show>
        </DropdownMenu.Trigger>
      )}
    </Show>
  );
}

export function ThreadMenu(props: ThreadHeaderProps & { mode: ThreadRowMode }) {
  const { t, format } = useText();
  let archivedMenu: HTMLDivElement | undefined;
  let actionsAnchor: HTMLElement | undefined;
  const [listOpen, setListOpen] = createSignal(false);
  const [actionsId, setActionsId] = createSignal("");
  const openActions = (clientX: number, clientY: number) => {
    setListOpen(false);
    setActionsId(props.activeId);
    actionsAnchor?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
  };
  return (
    <>
      <DropdownMenu.Root open={listOpen()} onOpenChange={setListOpen} placement="bottom-start" gutter={4}>
        <ThreadMenuTrigger {...props} onActions={openActions} />
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="agent-threads-menu">
            <DropdownMenu.Item disabled={!props.canStartNew} onSelectAfterClose={props.onNew}>
              <MessageCirclePlus aria-hidden="true" />
              {t("conversation.threads.new")}
            </DropdownMenu.Item>
            <Show when={props.threads.length > 0}>
              <DropdownMenu.Separator />
              <ThreadMenuList {...props} />
            </Show>
            <Show when={props.archived.length > 0 || props.olderArchived}>
              <DropdownMenu.Separator />
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger>
                  <Archive class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("conversation.threads.archived")}</span>
                  <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
                </DropdownMenu.SubTrigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.SubContent
                    ref={(element: HTMLDivElement) => {
                      archivedMenu = element;
                    }}
                    class="ui-action-menu agent-context-menu agent-context-submenu agent-threads-archived"
                  >
                    <For each={props.archived}>
                      {(thread) => (
                        <DropdownMenu.Item
                          class="agent-threads-menu-item"
                          onSelectAfterClose={() => props.onRestore(thread.id)}
                        >
                          <ThreadTitle class="agent-threads-menu-title" title={thread.title} naming={thread.naming} />
                          <span class="agent-threads-menu-time ui-menu-trailing">
                            {sidebarMessageTime(thread.updatedAt, format)}
                          </span>
                        </DropdownMenu.Item>
                      )}
                    </For>
                    <Show when={props.olderArchived}>
                      {(older) => (
                        <DropdownMenu.Item
                          class="agent-threads-menu-item"
                          closeOnSelect={false}
                          disabled={older().loading}
                          onSelect={() => {
                            archivedMenu?.focus();
                            props.onShowOlderArchived?.();
                          }}
                        >
                          {t("conversation.threads.archivedOlder")}
                        </DropdownMenu.Item>
                      )}
                    </Show>
                  </DropdownMenu.SubContent>
                </DropdownMenu.Portal>
              </DropdownMenu.Sub>
            </Show>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ContextMenu.Root>
        <ContextMenu.Trigger hidden ref={(element) => (actionsAnchor = element)} />
        <ContextMenu.Portal>
          <ContextMenu.Content
            class="agent-threads-tab-menu"
            aria-label={props.tabText?.actions ?? t("conversation.threads.actions")}
          >
            <ThreadTabMenuItems header={props} threadId={actionsId()} />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </>
  );
}
