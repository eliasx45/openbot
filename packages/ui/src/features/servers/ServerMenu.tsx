import { hasSingleCreditBalance } from "@openbot/contracts/credits";
import type { ServerSummary } from "@openbot/contracts/ipc";
import type { AppTextKey } from "@openbot/i18n";
import {
  AppWindow,
  BellOff,
  buttonVariants,
  Check,
  ChevronRight,
  ChevronsUpDown,
  ContextMenu,
  DropdownMenu,
  dialogShown,
  Moon,
  MotionTooltip,
  PanelLeft,
  Plus,
  Server,
} from "@openbot/ui";
import { SwapLabel } from "@openbot/ui/components/SwapLabel";
import { createEffect, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { useText } from "../../text";
import { prefersReducedMotion } from "../../utils";
import { CreditAmount, CreditIcon } from "../credits/CreditIcon";
import {
  type CreditsMenu,
  creditsRailMenu,
  creditsServer,
  personalCreditsBeside,
  singleServerCreditSummary,
} from "../credits/credits-store";
import { type RailOverflow, type RailOverflowRow, useRailOverflow } from "../window/rail-overflow";
import { type WrappedEntryProps, WrappedMenuCard } from "../wrapped/WrappedEntry";
import { type ServerActionCallbacks, ServerActionItems } from "./ServerActionItems";
import {
  ServerPlanBanner,
  ServerPlanChip,
  ServerPlanCount,
  serverPlanDaysLeft,
  serverPlanEnds,
  serverPlanStatusLabels,
} from "./ServerPlanEnd";
import {
  addServerLabel,
  type HiddenServer,
  HiddenServerFolderItem,
  ServerMark,
  ServerSleepDot,
  serverHostedSleep,
  serverMarkedThisComputer,
  serverStatusLabels,
} from "./ServerRail";

export type ServerView = "rail" | "menu";

const SERVER_VIEWS: readonly ServerView[] = ["rail", "menu"];

const SERVER_VIEW_LABELS = {
  rail: "server.menu.layoutRail",
  menu: "server.menu.layoutMenu",
} as const satisfies Record<ServerView, AppTextKey>;

const SERVER_VIEW_ICONS = { rail: PanelLeft, menu: ChevronsUpDown } as const satisfies Record<
  ServerView,
  typeof PanelLeft
>;

export interface ServerMenuProps extends ServerActionCallbacks {
  servers: ServerSummary[];
  serverName: string;
  view: ServerView;
  onViewChange: (view: ServerView) => void;
  onSelect: (serverId: string) => void;
  onAdd?: () => void;
  addCreatesServer?: boolean | undefined;
  onCreateLocal?: (() => void) | undefined;
  onInstallServer?: (() => void) | undefined;
  hiddenServers?: HiddenServer[] | undefined;
  compact?: boolean;
  rail?: boolean;
  credits?: CreditsMenu | undefined;
  wrapped?: WrappedEntryProps | undefined;
}

function isContextMenuKey(event: KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
}

function CheckCircle(props: { checked: boolean }) {
  return (
    <span class="ui-menu-check" data-checked={props.checked ? "" : undefined} aria-hidden="true">
      <Show when={props.checked}>
        <Check />
      </Show>
    </span>
  );
}

interface LabeledCredits {
  label: string;
  balance: number;
}

interface PersonalCredits extends LabeledCredits {
  detail: string | null;
}

function CreditsCard(
  props: LabeledCredits & { buyLabel: string; personal?: PersonalCredits | null; onOpen: () => void },
) {
  const { t, format } = useText();
  const spoken = (credits: LabeledCredits & { detail?: string | null }) => [
    credits.label,
    ...(credits.detail ? [credits.detail] : []),
    t("billing.credits.amount", { count: credits.balance, amount: format.number(credits.balance) }),
  ];
  return (
    <div class="server-menu-credits-card">
      <DropdownMenu.Item
        class="server-menu-credits-line"
        aria-label={[...spoken(props), ...(props.personal ? spoken(props.personal) : [])].join(", ")}
        onSelect={props.onOpen}
      >
        <span class="server-menu-credits-label">{props.label}</span>
        <CreditAmount credits={props.balance} class="ui-menu-trailing server-menu-credit-value" />
      </DropdownMenu.Item>
      <Show when={props.personal}>
        {(personal) => (
          <div class="server-menu-credits-personal" aria-hidden="true">
            <span class="server-menu-credits-personal-copy">
              {personal().label}
              <Show when={personal().detail}>
                {(detail) => <span class="server-menu-credits-personal-detail">{detail()}</span>}
              </Show>
            </span>
            <CreditAmount credits={personal().balance} class="server-menu-credit-value" />
          </div>
        )}
      </Show>
      <div class="server-menu-credits-buy">
        <CreditIcon class="server-menu-credits-buy-icon" tile />
        <span class="server-menu-credits-buy-label" aria-hidden="true">
          {t("billing.credits.buy")}
        </span>
        <DropdownMenu.Item class="server-menu-credits-get" aria-label={props.buyLabel} onSelect={props.onOpen}>
          {t("billing.credits.get")}
        </DropdownMenu.Item>
      </div>
    </div>
  );
}

/**
 * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): the rail buttons moved into
 * this menu, one row each. A row opens its page; drag it back onto the rail, or to another place in the
 * list; its end button moves it back to the rail.
 */
function RailOverflowRows(props: {
  overflow: RailOverflow;
  /** The rows to show: while the menu closes after a drag out, the rows as they were at the drop. */
  rows: readonly RailOverflowRow[];
  hidden: string | null;
  trigger: () => HTMLElement | undefined;
  ref: (element: HTMLElement) => void;
}) {
  return (
    <div role="none" class="server-menu-rail-items" ref={props.ref}>
      <For each={props.rows} keyed={(row) => row.id}>
        {(row) => (
          <div
            role="none"
            class="window-rail-more-row server-menu-rail-row"
            data-rail-row={row().id}
            data-rail-dragging={props.overflow.draggingRow() === row().id || props.hidden === row().id ? "" : undefined}
            style={{ "--rail-drag-y": `${props.overflow.rowOffset(row().id)}px` }}
            ref={(element: HTMLElement) => {
              element.addEventListener(
                "pointerdown",
                (event) => {
                  if (event.target instanceof Element && event.target.closest(".server-menu-rail-restore")) return;
                  props.overflow.rowPointerDown(event, row().id, element);
                },
                true,
              );
            }}
          >
            <Show
              when={row().submenu}
              fallback={
                <DropdownMenu.Item
                  onSelectAfterClose={() => {
                    const anchor = props.trigger();
                    if (anchor) row().open?.(anchor);
                  }}
                >
                  {row().icon("agent-context-icon size-4")}
                  <span>{row().label}</span>
                  <Show when={row().trailing}>{(trailing) => <span class="ui-menu-trailing">{trailing()}</span>}</Show>
                  <Show when={row().badge}>
                    <span class="server-menu-rail-badge" aria-hidden="true" />
                  </Show>
                </DropdownMenu.Item>
              }
            >
              {(submenu) => {
                // The submenu closes while any row is dragged, and stays closed under the drag.
                const [subOpen, setSubOpen] = createSignal(false);
                const notifyOpen = (next: boolean) => {
                  const prev = subOpen();
                  setSubOpen(next);
                  if (prev !== next) {
                    submenu().onOpenChange?.(next);
                    if (next) submenu().onOpen?.();
                  }
                };
                onCleanup(() => {
                  if (subOpen()) submenu().onOpenChange?.(false);
                });
                return (
                  <DropdownMenu.Sub
                    gutter={36}
                    open={subOpen() && props.overflow.draggingRow() === null}
                    onOpenChange={(open: boolean) => notifyOpen(open && props.overflow.draggingRow() === null)}
                  >
                    <DropdownMenu.SubTrigger>
                      {row().icon("agent-context-icon size-4")}
                      <span>{row().label}</span>
                      <Show when={row().trailing}>
                        {(trailing) => <span class="ui-menu-trailing">{trailing()}</span>}
                      </Show>
                      <Show when={row().badge}>
                        <span class="server-menu-rail-badge" aria-hidden="true" />
                      </Show>
                      <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.SubContent
                        class={submenu().contentClass ?? "ui-action-menu agent-context-menu help-menu"}
                      >
                        {submenu().items()}
                      </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Sub>
                );
              }}
            </Show>
            <DropdownMenu.Item
              class="window-rail-more-pin server-menu-rail-restore"
              aria-label={props.overflow.moveToRailLabel(row())}
              onSelectAfterClose={() => props.overflow.moveToRail(row().id)}
            >
              <PanelLeft class="agent-context-icon size-4" aria-hidden="true" />
            </DropdownMenu.Item>
          </div>
        )}
      </For>
    </div>
  );
}

let lastShown: { id: string | undefined; name: string } | undefined;

export function ServerMenu(props: ServerMenuProps) {
  const { t, format } = useText();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const rail = untrack(() => props.rail === true);
  let anchor: HTMLElement | undefined;
  let trigger: HTMLElement | undefined;
  const activeServer = () => props.servers.find((server) => server.active);
  const activeServers = () => props.servers.filter((server) => server.active);
  const activeSleep = () => {
    const server = activeServer();
    return server ? serverHostedSleep(server) : null;
  };
  const planEnds = () => serverPlanEnds(props.servers, props.planDeletesAt);
  const planDeletesAt = (serverId: string) => props.planDeletesAt?.(serverId) ?? null;
  const openServerCredits = () => (props.credits ? creditsRailMenu(props.credits, props.servers) : null);
  const creditBalance = (server?: ServerSummary) => {
    const state = props.credits?.state;
    if (!state?.available) return null;
    const id = server?.kind === "local" ? props.credits?.localServerId : server?.id;
    const wallet = creditsServer(state, id ?? null);
    if (server && !wallet) return null;
    const open = !server || server.active ? openServerCredits() : null;
    if (open) return open.primary;
    return singleServerCreditSummary(state) ?? wallet ?? { balance: state.balance, serverId: null, name: null };
  };
  const buyLabel = (name: string | null) => (name ? t("billing.credits.buyFor", { name }) : t("billing.credits.buy"));
  const creditLabel = (serverId: string | null, serverLabel: string | null) => {
    const state = props.credits?.state;
    if (state && hasSingleCreditBalance(state)) return t("billing.credits.title");
    return serverId === null ? t("billing.credits.yours") : (serverLabel ?? t("billing.credits.serversTitle"));
  };
  const personalCredits = (): PersonalCredits | null => {
    const open = openServerCredits();
    if (!open || open.primary.serverId === null) return null;
    const { balance, movableOnly } = personalCreditsBeside(open);
    if (balance === 0) return null;
    return { label: t("billing.credits.yours"), detail: movableOnly ? t("app.rail.creditsMovable") : null, balance };
  };
  const creditsCard = (server?: () => ServerSummary) => (
    <Show when={creditBalance(server?.())}>
      {(target) => (
        <CreditsCard
          label={creditLabel(target().serverId, server ? null : target().name)}
          buyLabel={buyLabel(target().name)}
          balance={target().balance}
          personal={server ? null : personalCredits()}
          onOpen={() => props.credits?.onOpen(target().serverId)}
        />
      )}
    </Show>
  );
  const wrappedCard = () => (
    <Show when={props.wrapped}>
      {(wrapped) => <WrappedMenuCard year={wrapped().year} onOpen={() => wrapped().onOpen()} />}
    </Show>
  );
  function changeMenuOpen(open: boolean): void {
    if (open) setFrozenRows(null);
    setMenuOpen(open);
    if (open) props.credits?.onRefresh();
  }
  const planCount = () => {
    const first = props.view === "menu" ? planEnds()[0] : undefined;
    return first ? serverPlanDaysLeft(first.deleteAt) : null;
  };
  const triggerTitle = () => {
    const sleep = activeSleep();
    if (sleep === "sleeping") return t("server.sleep.tooltipSleeping", { name: props.serverName });
    if (sleep === "waking") return t("server.sleep.tooltipWaking", { name: props.serverName });
    return props.serverName;
  };
  // Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): on the page rail, this
  // button takes rail buttons dropped on it and lists them in its menu.
  const overflow = rail ? useRailOverflow() : null;
  let railList: HTMLElement | undefined;
  // A row dragged out closes the menu: it fades out with its rows as they were, the dragged one hidden,
  // so no row moves while it fades (the menu sits on its bottom edge and would shrink under them).
  const [frozenRows, setFrozenRows] = createSignal<{
    rows: readonly RailOverflowRow[];
    hidden: string | null;
  } | null>(null);
  if (overflow) {
    const unregister = overflow.registerHost({
      trigger: () => trigger,
      list: () => (railList?.isConnected ? railList : undefined),
      close: () => {
        setFrozenRows({ rows: overflow.rows(), hidden: overflow.draggingRow() });
        setMenuOpen(false);
      },
    });
    onCleanup(unregister);
    createEffect(
      () => overflow.received(),
      (count) => {
        if (count === 0 || !trigger || prefersReducedMotion() || typeof trigger.animate !== "function") return;
        trigger.animate([{ scale: "1" }, { scale: "1.16" }, { scale: "1" }], {
          duration: 340,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        });
      },
    );
  }
  const shownRailRows = () => frozenRows()?.rows ?? overflow?.rows() ?? [];
  const railRows = () => (overflow && shownRailRows().length > 0 ? overflow : null);
  const shownBefore = lastShown;
  let markId = shownBefore?.id;
  createEffect(
    () => ({ id: activeServer()?.id, name: props.serverName }),
    (shown) => {
      lastShown = shown;
    },
  );

  function openActions(clientX: number, clientY: number): void {
    anchor?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY }));
  }

  function selectServer(server: ServerSummary): void {
    setMenuOpen(false);
    if (!server.active) props.onSelect(server.id);
  }

  function selectOnKey(row: HTMLElement, server: () => ServerSummary): void {
    row.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      selectServer(server());
    });
  }

  const triggerButton = () => (
    <DropdownMenu.Trigger
      ref={(element) => (trigger = element)}
      class={
        rail
          ? "window-rail-button window-rail-server"
          : buttonVariants({ variant: "ghost", size: "sm", class: "sidebar-server-name no-drag" })
      }
      aria-label={[
        t("server.menu.open", { name: props.serverName }),
        ...(activeSleep() === "sleeping" ? [t("server.state.sleeping")] : []),
        ...(activeSleep() === "waking" ? [t("server.state.waking")] : []),
        // Fork: the badges of the rail buttons moved into this menu.
        ...(overflow?.rows().flatMap((row) => (row.badge ? [row.notice ?? row.label] : [])) ?? []),
        ...(props.view === "menu"
          ? planEnds().flatMap((end) => [
              end.server.name,
              ...serverPlanStatusLabels(end.server, end.deleteAt, t, format),
            ])
          : []),
      ].join(", ")}
      aria-hidden={props.compact ? "true" : undefined}
      aria-keyshortcuts="Shift+F10"
      data-rail-drop={overflow?.dropActive() ? "" : undefined}
      tabindex={props.compact ? -1 : 0}
      title={rail ? undefined : triggerTitle()}
      onContextMenu={(event) => {
        event.preventDefault();
        openActions(event.clientX, event.clientY);
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKey(event)) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        if (rail) openActions(bounds.right, bounds.top);
        else openActions(bounds.left, bounds.bottom);
      }}
    >
      <For each={activeServers()} keyed={(server) => server.id}>
        {(server) => {
          const id = untrack(() => server().id);
          const entering = markId !== undefined && markId !== id;
          markId = id;
          return (
            <span
              class="server-menu-mark sidebar-server-name-mark"
              data-entering={entering ? "" : undefined}
              aria-hidden="true"
            >
              <ServerMark server={server()} />
            </span>
          );
        }}
      </For>
      <Show
        when={!rail}
        fallback={
          <Show when={activeSleep()}>
            {(sleep) => (
              <span class="server-menu-sleep window-rail-server-sleep" data-state={sleep()} aria-hidden="true" />
            )}
          </Show>
        }
      >
        <SwapLabel class="sidebar-server-name-label" text={props.serverName} from={shownBefore?.name} dir="auto" />
        <Show when={activeSleep()}>
          {(sleep) => <Moon class="sidebar-server-name-sleep" data-state={sleep()} aria-hidden="true" />}
        </Show>
        <ChevronsUpDown class="sidebar-server-name-chevron" aria-hidden="true" />
      </Show>
      <Show when={planCount()}>{(count) => <ServerPlanCount count={count()} class="server-plan-trigger-count" />}</Show>
      <Show when={overflow?.badge()}>
        <span class="window-rail-notice" aria-hidden="true" />
      </Show>
    </DropdownMenu.Trigger>
  );

  return (
    <>
      <DropdownMenu.Root
        open={menuOpen()}
        onOpenChange={changeMenuOpen}
        placement={rail ? "right-end" : "bottom-start"}
        gutter={rail ? 10 : 6}
      >
        <Show when={rail} fallback={triggerButton()}>
          <MotionTooltip content={triggerTitle()} suppressed={menuOpen() || dialogShown()}>
            {triggerButton()}
          </MotionTooltip>
        </Show>
        <DropdownMenu.Portal>
          <DropdownMenu.Content class="agent-context-menu server-menu" aria-label={t("server.menu.label")}>
            <Show
              when={props.view === "menu"}
              fallback={
                <>
                  {creditsCard()}
                  {wrappedCard()}
                  <Show when={railRows()}>
                    {(rows) => (
                      <>
                        <RailOverflowRows
                          overflow={rows()}
                          rows={shownRailRows()}
                          hidden={frozenRows()?.hidden ?? null}
                          trigger={() => trigger}
                          ref={(element) => (railList = element)}
                        />
                        <DropdownMenu.Separator />
                      </>
                    )}
                  </Show>
                  <Show when={props.onOpenSettings ? activeServer() : undefined}>
                    {(server) => (
                      <ServerActionItems
                        menu={DropdownMenu}
                        server={server()}
                        trigger={() => trigger ?? null}
                        onOpenSettings={props.onOpenSettings}
                        onLeave={props.onLeave}
                        onDelete={props.onDelete}
                        canDelete={props.canDelete}
                        onRestart={props.onRestart}
                        canRestart={props.canRestart}
                        onRemove={props.onRemove}
                        canRemove={props.canRemove}
                        onHide={props.onHide}
                        canHide={props.canHide}
                      />
                    )}
                  </Show>
                </>
              }
            >
              <Show when={props.onRenewPlan}>
                {(onRenewPlan) => (
                  <For each={planEnds()} keyed={(end) => end.server.id}>
                    {(end) => <ServerPlanBanner menu={DropdownMenu} end={end()} onRenew={onRenewPlan()} />}
                  </For>
                )}
              </Show>
              {creditsCard()}
              {wrappedCard()}
              <div class="ui-menu-label" aria-hidden="true">
                {t("server.rail.label")}
              </div>
              <div class="server-menu-list">
                <For each={props.servers} keyed={(server) => server.id}>
                  {(server) => (
                    <DropdownMenu.Sub>
                      <DropdownMenu.SubTrigger
                        class="server-menu-row"
                        aria-label={[
                          server().name,
                          ...(serverMarkedThisComputer(server(), props.servers) ? [t("server.rail.thisComputer")] : []),
                          ...serverStatusLabels(server(), t),
                          ...serverPlanStatusLabels(server(), planDeletesAt(server().id), t, format),
                        ].join(", ")}
                        aria-current={server().active ? "true" : undefined}
                        data-cuelume-navigate=""
                        onClick={() => selectServer(server())}
                        ref={(row) => selectOnKey(row, server)}
                      >
                        <CheckCircle checked={server().active} />
                        <span class="server-menu-mark" aria-hidden="true">
                          <ServerMark server={server()} />
                        </span>
                        <span class="server-menu-text">
                          <span class="server-menu-name">{server().name}</span>
                          <Show when={serverMarkedThisComputer(server(), props.servers)}>
                            <span class="server-menu-location">{t("server.rail.thisComputer")}</span>
                          </Show>
                        </span>
                        <ServerSleepDot server={server()} class="server-menu-sleep" />
                        <Show when={server().notificationsMuted}>
                          <BellOff class="server-menu-muted size-3" aria-hidden="true" />
                        </Show>
                        <ServerPlanChip server={server()} deleteAt={planDeletesAt(server().id)} />
                        <ChevronRight class="agent-context-submenu-chevron size-4" aria-hidden="true" />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          class="ui-action-menu agent-context-menu server-submenu"
                          aria-label={t("server.rail.actions")}
                        >
                          {creditsCard(server)}
                          <ServerActionItems
                            menu={DropdownMenu}
                            server={server()}
                            trigger={() => trigger ?? null}
                            onSetMuted={props.onSetMuted}
                            onOpenNotificationSettings={props.onOpenNotificationSettings}
                            onOpenSettings={props.onOpenSettings}
                            onLeave={props.onLeave}
                            onDelete={props.onDelete}
                            canDelete={props.canDelete}
                            onRestart={props.onRestart}
                            canRestart={props.canRestart}
                            onRemove={props.onRemove}
                            canRemove={props.canRemove}
                            onHide={props.onHide}
                            canHide={props.canHide}
                          />
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  )}
                </For>
                <HiddenServerFolderItem servers={props.hiddenServers ?? []} />
              </div>
              <Show when={props.onAdd}>
                <DropdownMenu.Item class="server-menu-add" onSelect={() => props.onAdd?.()}>
                  <span class="server-menu-add-circle" aria-hidden="true">
                    <Plus />
                  </span>
                  <span>{t(addServerLabel(props))}</span>
                </DropdownMenu.Item>
              </Show>
              <Show when={props.onCreateLocal}>
                {(onCreateLocal) => (
                  <DropdownMenu.Item class="server-menu-add" onSelect={() => onCreateLocal()()}>
                    <span class="server-menu-add-circle" aria-hidden="true">
                      <Plus />
                    </span>
                    <span>{t("server.local.createTitle")}</span>
                  </DropdownMenu.Item>
                )}
              </Show>
              <Show when={props.onInstallServer}>
                {(onInstallServer) => (
                  <DropdownMenu.Item class="server-menu-add" onSelect={() => onInstallServer()()}>
                    <span class="server-menu-add-circle" aria-hidden="true">
                      <Server />
                    </span>
                    <span>{t("server.install.title")}</span>
                  </DropdownMenu.Item>
                )}
              </Show>
              <Show when={railRows()}>
                {(rows) => (
                  <>
                    <DropdownMenu.Separator />
                    <RailOverflowRows
                      overflow={rows()}
                      rows={shownRailRows()}
                      hidden={frozenRows()?.hidden ?? null}
                      trigger={() => trigger}
                      ref={(element) => (railList = element)}
                    />
                  </>
                )}
              </Show>
              <Show when={activeServer()}>
                {(server) => (
                  <>
                    <DropdownMenu.Separator />
                    <ServerActionItems
                      menu={DropdownMenu}
                      server={server()}
                      trigger={() => trigger ?? null}
                      onOpenSettings={props.onOpenSettings}
                      onLeave={props.onLeave}
                      onDelete={props.onDelete}
                      canDelete={props.canDelete}
                      onRestart={props.onRestart}
                      canRestart={props.canRestart}
                      onRemove={props.onRemove}
                      canRemove={props.canRemove}
                      onHide={props.onHide}
                      canHide={props.canHide}
                    />
                  </>
                )}
              </Show>
            </Show>
            <DropdownMenu.Separator />
            <DropdownMenu.Sub>
              <DropdownMenu.SubTrigger>
                <AppWindow class="agent-context-icon size-4" aria-hidden="true" />
                <span>{t("server.menu.layout")}</span>
                <span class="ui-menu-trailing">{t(SERVER_VIEW_LABELS[props.view])}</span>
                <ChevronRight
                  class="agent-context-submenu-chevron server-menu-layout-chevron size-4"
                  aria-hidden="true"
                />
              </DropdownMenu.SubTrigger>
              <DropdownMenu.Portal>
                <DropdownMenu.SubContent class="ui-action-menu agent-context-menu">
                  <DropdownMenu.RadioGroup
                    aria-label={t("server.menu.layout")}
                    value={props.view}
                    onChange={(value) => {
                      const view = SERVER_VIEWS.find((candidate) => candidate === value);
                      if (view) props.onViewChange(view);
                    }}
                  >
                    <For each={SERVER_VIEWS}>
                      {(view) => {
                        const Icon = SERVER_VIEW_ICONS[view];
                        return (
                          <DropdownMenu.RadioItem value={view}>
                            <CheckCircle checked={props.view === view} />
                            <Icon class="agent-context-icon size-4" aria-hidden="true" />
                            <span>{t(SERVER_VIEW_LABELS[view])}</span>
                          </DropdownMenu.RadioItem>
                        );
                      }}
                    </For>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.SubContent>
              </DropdownMenu.Portal>
            </DropdownMenu.Sub>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger
          hidden
          ref={(element) => (anchor = element)}
          onContextMenu={(event) => {
            if (!activeServer()) event.preventDefault();
          }}
        />
        <ContextMenu.Portal>
          <ContextMenu.Content class="agent-context-menu" aria-label={t("server.rail.actions")}>
            <Show when={activeServer()}>
              {(server) => (
                <ServerActionItems
                  menu={ContextMenu}
                  server={server()}
                  trigger={() => trigger ?? null}
                  onSetMuted={props.onSetMuted}
                  onOpenNotificationSettings={props.onOpenNotificationSettings}
                  onOpenSettings={props.onOpenSettings}
                  onLeave={props.onLeave}
                  onDelete={props.onDelete}
                  canDelete={props.canDelete}
                  onRestart={props.onRestart}
                  canRestart={props.canRestart}
                  onRemove={props.onRemove}
                  canRemove={props.canRemove}
                  onHide={props.onHide}
                  canHide={props.canHide}
                />
              )}
            </Show>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </>
  );
}
