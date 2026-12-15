import { AppLogo, type AppLogoVariant, ProviderLogo } from "@openbot/brand";
import type { CreditMediaModel } from "@openbot/contracts/credit-media";
import { PLANNER_PAGES, type PlannerPage } from "@openbot/contracts/planner";
import { usageTone } from "@openbot/team-client/plan-limits";
import {
  AppWindow,
  Button,
  ContextMenu,
  DropdownMenu,
  Eye,
  EyeOff,
  Gauge,
  MotionTooltip,
  Pin,
  PinOff,
  Plug,
  RotateCcw,
  Server,
  toast,
} from "@openbot/ui";
import { AccountUsageDetails, AccountUsageWindowList } from "@openbot/ui/features/account/AccountUsageDetails";
import type { AccountUsagePaceChoice, AccountUsageProviderRow } from "@openbot/ui/features/account/account-usage-view";
import { useText } from "@openbot/ui/text";
import { Dynamic, type JSX } from "@solidjs/web";
import { createContext, createMemo, createSignal, For, onCleanup, onSettled, Show, useContext } from "solid-js";
import { CreditIcon } from "../credits/CreditIcon";
import { CreditsRailChip } from "../credits/CreditsRailChip";
import { createRailDrag } from "./createRailDrag";
import { PLANNER_RAIL_PAGES } from "./planner-rail-pages";
import { RailIcon } from "./RailIcon";
import { RailServerResources, type RailServerResourcesData } from "./RailServerResources";
import {
  EMPTY_RAIL_LAYOUT,
  moveRailItem,
  type RailItemSpec,
  type RailLayout,
  type RailPlace,
  resolveRailLayout,
  restoreRailItem,
} from "./rail-layout";
import {
  type RailOverflow,
  type RailOverflowHost,
  RailOverflowProvider,
  type RailOverflowRow,
  RailParkedProvider,
  type RailSubmenu,
} from "./rail-overflow";

interface RailMenuItem {
  label: string;
  icon: typeof AppWindow;
  open: (button: HTMLElement) => void;
  /** Fork: a line above the item. */
  separated?: boolean | undefined;
}

function RailContextMenu(props: {
  label: string;
  items: readonly RailMenuItem[];
  button: () => HTMLElement | undefined;
}) {
  return (
    <ContextMenu.Portal>
      <ContextMenu.Content class="agent-context-menu" aria-label={props.label}>
        <For each={props.items}>
          {(item, index) => (
            <>
              <Show when={item.separated && index() > 0}>
                <ContextMenu.Separator />
              </Show>
              <ContextMenu.Item
                onSelectAfterClose={() => {
                  const button = props.button();
                  if (button) item.open(button);
                }}
              >
                <Dynamic component={item.icon} class="agent-context-icon size-4" aria-hidden="true" />
                <span>{item.label}</span>
              </ContextMenu.Item>
            </>
          )}
        </For>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}

/** Fork: the rail button's right-click menu is open, so its tooltip stays closed. */
const RailItemMenuOpen = createContext<() => boolean>(() => false);

function RailButton(props: {
  label: string;
  card?: () => JSX.Element;
  current?: boolean;
  class?: string;
  /** Fork: a small dot on the button (an update, a low limit). */
  notice?: boolean | undefined;
  onClick: (button: HTMLElement) => void;
  onPreload?: (() => void) | undefined;
  children: JSX.Element;
}) {
  const menuOpen = useContext(RailItemMenuOpen);
  const button = () => (
    <Button
      variant="ghost"
      type="button"
      class={props.class ? `window-rail-button ${props.class}` : "window-rail-button"}
      aria-label={props.label}
      aria-current={props.current ? "page" : undefined}
      onPointerEnter={() => props.onPreload?.()}
      onFocus={() => props.onPreload?.()}
      onClick={(event) => props.onClick(event.currentTarget)}
    >
      {props.children}
      <Show when={props.notice}>
        <span class="window-rail-notice" aria-hidden="true" />
      </Show>
    </Button>
  );
  return (
    <Show
      when={props.card}
      fallback={
        <MotionTooltip content={props.label} suppressed={menuOpen()}>
          {button()}
        </MotionTooltip>
      }
    >
      {(card) => (
        <MotionTooltip
          content={card()()}
          class="ui-popover-menu-surface account-usage-popover window-rail-usage-card"
          placement="right-end"
          openDelay={250}
          closeDelay={75}
          suppressed={menuOpen()}
        >
          {button()}
        </MotionTooltip>
      )}
    </Show>
  );
}

export interface CustomAgentUsageRailRow {
  id: string;
  name: string;
  text: string;
}

function UsageCardSummary(props: { children: JSX.Element }) {
  let summary: HTMLDivElement | undefined;
  const fit = () => {
    const card = summary?.parentElement;
    if (!summary || !card) return;
    card.style.removeProperty("width");
    const box = card.getBoundingClientRect();
    const scale = box.width / card.offsetWidth || 1;
    let right = 0;
    for (const child of summary.children) {
      if (child instanceof HTMLElement && child.tagName !== "HEADER")
        right = Math.max(right, (child.getBoundingClientRect().right - box.left) / scale);
    }
    const style = getComputedStyle(card);
    const width =
      Math.ceil(right + Number.parseFloat(style.paddingRight) + Number.parseFloat(style.borderRightWidth)) + 1;
    if (right > 0 && width < card.offsetWidth) card.style.width = `${width}px`;
  };
  onSettled(() => {
    const element = summary;
    if (!element) return;
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  });
  return (
    <div class="window-rail-usage-summary" ref={(element) => (summary = element)}>
      {props.children}
    </div>
  );
}

function UsageButton(props: {
  rows: readonly AccountUsageProviderRow[];
  customAgents: readonly CustomAgentUsageRailRow[];
  notice?: boolean | undefined;
  pace: AccountUsagePaceChoice | undefined;
  onOpen: (button: HTMLElement) => void;
}) {
  const { t, format } = useText();
  const label = () => {
    const names = [...props.rows.map((row) => row.name), ...props.customAgents.map((row) => row.name)];
    if (props.rows.length === 0) return t("app.rail.customAgentUsage", { name: format.list(names) });
    return t("app.rail.usageRings", {
      name: format.list(names),
      windows: props.rows
        .flatMap((row) => row.windows)
        .map((window) =>
          t("account.usage.row.windowUsed", { window: window.label, percent: 100 - window.remainingPercent }),
        )
        .join(", "),
    });
  };
  /** One column per provider, in first-seen order; each column stacks that provider's accounts. */
  const groups = () => {
    const byProvider = new Map<string, AccountUsageProviderRow[]>();
    for (const row of props.rows) {
      const group = byProvider.get(row.provider);
      if (group) group.push(row);
      else byProvider.set(row.provider, [row]);
    }
    return [...byProvider.values()];
  };
  return (
    <RailButton
      label={label()}
      card={() => (
        <UsageCardSummary>
          <header class="account-usage-popover-header">
            <div class="account-usage-popover-heading">
              <Gauge aria-hidden="true" />
              <h2 class="account-usage-popover-title">{t("account.usage.title")}</h2>
            </div>
          </header>
          <For each={groups()} keyed={(group) => group[0]?.provider ?? ""}>
            {(group) => (
              <div class="window-rail-usage-column">
                <AccountUsageDetails
                  rows={[...group()]}
                  loading={false}
                  error={null}
                  refreshActive={false}
                  refreshDisabled
                  onRefresh={() => undefined}
                  title={null}
                  pace={props.pace}
                />
              </div>
            )}
          </For>
          <For each={props.customAgents} keyed={(row) => row.id}>
            {(row) => (
              <div class="window-rail-agent-usage">
                <h2 class="account-usage-popover-title">{row().name}</h2>
                <p class="window-rail-agent-usage-text">{row().text}</p>
              </div>
            )}
          </For>
        </UsageCardSummary>
      )}
      notice={props.notice}
      onClick={props.onOpen}
    >
      <Gauge aria-hidden="true" />
    </RailButton>
  );
}

export interface MediaCreditsRailRow {
  key: string;
  provider: "sunra" | "higgsfield";
  name: string;
  available: number;
  quota: number | null;
  number?: number | undefined;
}

function mediaCreditsPercent(row: MediaCreditsRailRow): number {
  const quota = row.quota ?? 0;
  return quota > 0 ? Math.min(100, Math.round((row.available / quota) * 100)) : 0;
}

function mediaCreditsTone(row: MediaCreditsRailRow) {
  if (row.quota !== null) return usageTone(mediaCreditsPercent(row));
  return row.available > 0 ? "neutral" : "critical";
}

function CreditsRailButton(props: {
  balance: number | undefined;
  welcome: number | null | undefined;
  current: boolean;
  agents: boolean | undefined;
  onAgentsChange: ((agents: boolean) => void) | undefined;
  ask: boolean | undefined;
  onAskChange: ((ask: boolean) => void) | undefined;
  walletName: string | null | undefined;
  onMove: (() => void) | undefined;
  onOpenPrices: (() => void) | undefined;
  creditModels: readonly CreditMediaModel[] | undefined;
  onOpen: () => void;
}) {
  const { t } = useText();
  return (
    <Show
      when={props.balance === undefined}
      fallback={
        <CreditsRailChip
          balance={props.balance ?? 0}
          welcome={props.welcome}
          current={props.current}
          agents={props.agents}
          onAgentsChange={props.onAgentsChange}
          ask={props.ask}
          onAskChange={props.onAskChange}
          walletName={props.walletName}
          onMove={props.onMove}
          onOpenPrices={props.onOpenPrices}
          creditModels={props.creditModels}
          onBuy={props.onOpen}
        />
      }
    >
      <RailButton label={t("app.rail.credits")} class="credit-rail-icon" current={props.current} onClick={props.onOpen}>
        <span class="credit-rail-tile">
          <CreditIcon />
        </span>
      </RailButton>
    </Show>
  );
}

function MediaCreditsButton(props: { row: MediaCreditsRailRow; onOpen: (button: HTMLElement) => void }) {
  const { t, format } = useText();
  const percent = () => mediaCreditsPercent(props.row);
  const label = () => {
    const credits = format.number(props.row.available);
    const quota = props.row.quota;
    return quota !== null
      ? t("app.rail.mediaCreditsQuota", { name: props.row.name, credits, quota: format.number(quota) })
      : t("app.rail.mediaCredits", { name: props.row.name, credits });
  };
  return (
    <RailButton
      label={label()}
      card={() => (
        <ul class="account-usage-providers" aria-label={props.row.name}>
          <li class="account-usage-provider">
            <ProviderLogo provider={props.row.provider} class="account-usage-provider-logo" />
            <Show
              when={props.row.quota !== null}
              fallback={
                <>
                  <span class="account-usage-provider-copy">
                    <strong class="account-usage-provider-name">{props.row.name}</strong>
                    <span class="account-usage-provider-meta">{t("app.rail.mediaCreditsMeta")}</span>
                  </span>
                  <strong class="account-usage-provider-remaining">{format.number(props.row.available)}</strong>
                </>
              }
            >
              <strong class="account-usage-provider-name">{props.row.name}</strong>
              <AccountUsageWindowList
                windows={[
                  {
                    label: t("app.rail.mediaCreditsWindow", {
                      credits: format.number(props.row.available),
                      quota: format.number(props.row.quota ?? 0),
                    }),
                    remainingPercent: percent(),
                    tone: usageTone(percent()),
                    durationMins: null,
                    resetsAt: null,
                    resetsAtLabel: null,
                  },
                ]}
                now={Date.now()}
              />
            </Show>
          </li>
        </ul>
      )}
      class="window-rail-credits"
      onClick={props.onOpen}
    >
      <ProviderLogo provider={props.row.provider} class="window-rail-credits-logo" />
      <span class="window-rail-credits-count" data-usage-tone={mediaCreditsTone(props.row)} aria-hidden="true">
        {format.compact(props.row.available)}
      </span>
      <Show when={props.row.number}>
        {(number) => (
          <span class="window-rail-credits-badge" aria-hidden="true">
            {number()}
          </span>
        )}
      </Show>
    </RailButton>
  );
}

export type PageRailPage =
  | "agents"
  | "dashboard"
  | "workflows"
  | "tasks"
  | "schedule"
  | "usage"
  | "library"
  | "providers"
  | "crm"
  | "apps" // Fork (docs/fork/FEATURES.md #123)
  | PlannerPage // Fork (docs/fork/FEATURES.md #146)
  | "email"
  | "marketplace"
  | "credits"
  | "settings";

export const PAGE_RAIL_PINNABLE_PAGES = [
  "dashboard",
  "workflows",
  "tasks",
  "schedule",
  "usage",
  "library",
  "providers",
  "crm",
  "apps", // Fork (docs/fork/FEATURES.md #123)
  ...PLANNER_PAGES, // Fork (docs/fork/FEATURES.md #146)
  "email",
] as const satisfies readonly PageRailPage[];
export type PageRailPinnablePage = (typeof PAGE_RAIL_PINNABLE_PAGES)[number];

export const PAGE_RAIL_HIDEABLE_ITEMS = ["credits", "marketplace", "help", "serverResources"] as const;
export type PageRailHideableItem = (typeof PAGE_RAIL_HIDEABLE_ITEMS)[number];
export const PAGE_RAIL_HIDDEN_BY_DEFAULT: ReadonlySet<PageRailHideableItem> = new Set(["serverResources"]);

function isPinnablePage(id: string): id is PageRailPinnablePage {
  return PAGE_RAIL_PINNABLE_PAGES.some((page) => page === id);
}

export interface PageRailProps {
  hidden: boolean;
  current: PageRailPage | null;
  pinned: readonly PageRailPinnablePage[];
  onPinChange: (page: PageRailPinnablePage, pinned: boolean) => void;
  usageRows: readonly AccountUsageProviderRow[];
  onRefreshUsage?: (() => Promise<void>) | undefined;
  usagePace?: AccountUsagePaceChoice | undefined;
  customAgentUsage?: readonly CustomAgentUsageRailRow[] | undefined;
  mediaCredits?: readonly MediaCreditsRailRow[] | undefined;
  onMediaCredits?: ((provider: MediaCreditsRailRow["provider"]) => void) | undefined;
  onAgents: () => void;
  onDashboard?: ((button: HTMLElement) => void) | undefined;
  onDashboardWindow?: (() => void) | undefined;
  onWorkflows?: (() => void) | undefined;
  onPreloadWorkflows?: (() => void) | undefined;
  onTasks?: ((button: HTMLElement) => void) | undefined;
  onSchedule?: ((button: HTMLElement) => void) | undefined;
  onUsage: (button: HTMLElement) => void;
  onLibrary?: ((button: HTMLElement) => void) | undefined;
  onProviders?: ((button: HTMLElement) => void) | undefined;
  onCrm?: ((button: HTMLElement) => void) | undefined;
  onCrmConnectors?: ((button: HTMLElement) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #123): the saved apps page. */
  onApps?: ((button: HTMLElement) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #146): the planner pages, only while "Planner (preview)" is on. */
  onPlannerPage?: ((page: PlannerPage, button: HTMLElement) => void) | undefined;
  onEmail?: ((button: HTMLElement) => void) | undefined;
  onEmailWindow?: (() => void) | undefined;
  onMarketplace?: (() => void) | undefined;
  onCredits?: (() => void) | undefined;
  creditBalance?: number | undefined;
  creditWelcome?: number | null | undefined;
  creditAgents?: boolean | undefined;
  onCreditAgentsChange?: ((agents: boolean) => void) | undefined;
  creditAsk?: boolean | undefined;
  onCreditAskChange?: ((ask: boolean) => void) | undefined;
  creditWalletName?: string | null | undefined;
  onCreditMove?: (() => void) | undefined;
  onCreditPrices?: (() => void) | undefined;
  creditModels?: readonly CreditMediaModel[] | undefined;
  hiddenItems?: readonly PageRailHideableItem[] | undefined;
  onHiddenChange?: ((item: PageRailHideableItem, hidden: boolean) => void) | undefined;
  onSettings: (button: HTMLElement) => void;
  settingsNotice?: string | undefined;
  help: JSX.Element;
  server?: JSX.Element;
  serverResources?: RailServerResourcesData | null | undefined;
  logo?: { variant: AppLogoVariant; href?: string | undefined } | undefined;
  /**
   * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): where each button shows.
   * Without it the rail keeps the layout for as long as it is open.
   */
  railLayout?: RailLayout | undefined;
  onRailLayoutChange?: ((layout: RailLayout) => void) | undefined;
  /** "Reset rail": the default layout and pins. Without it, only the layout is reset. */
  onRailReset?: (() => void) | undefined;
}

interface RailPage {
  id: PageRailPinnablePage;
  label: string;
  icon?: typeof AppWindow | undefined;
  open: (button: HTMLElement) => void;
  preload?: (() => void) | undefined;
  menu?: readonly RailMenuItem[] | undefined;
}

type StandardRailIconName = Parameters<typeof RailIcon>[0]["name"];

function renderRailPageIcon(page: Pick<RailPage, "id" | "icon">, className?: string): JSX.Element {
  return page.icon ? (
    <Dynamic component={page.icon} class={className} aria-hidden="true" />
  ) : (
    <RailIcon name={page.id as StandardRailIconName} class={className} />
  );
}

function RailMoreMenu(props: {
  pages: readonly RailPage[];
  current: PageRailPage | null;
  onRail: (page: PageRailPinnablePage) => boolean;
  onPinChange: (page: PageRailPinnablePage, pinned: boolean) => void;
}) {
  const { t } = useText();
  const [open, setOpen] = createSignal(false);
  let trigger: HTMLElement | undefined;
  let anchor: DOMRect | undefined;
  const changeOpen = (next: boolean) => {
    anchor = next ? trigger?.getBoundingClientRect() : undefined;
    setOpen(next);
  };
  const pinned = (page: PageRailPinnablePage) => props.onRail(page);
  const currentInMenu = () => props.pages.some((page) => page.id === props.current && !pinned(page.id));
  return (
    <DropdownMenu.Root
      placement="right-start"
      gutter={10}
      onOpenChange={changeOpen}
      getAnchorRect={(element?: HTMLElement) => anchor ?? element?.getBoundingClientRect()}
    >
      <MotionTooltip content={t("app.rail.more")} suppressed={open()}>
        <DropdownMenu.Trigger
          ref={(element: HTMLElement) => {
            trigger = element;
          }}
          class="window-rail-button"
          aria-label={t("app.rail.more")}
          aria-current={currentInMenu() ? "page" : undefined}
        >
          <RailIcon name="more" />
        </DropdownMenu.Trigger>
      </MotionTooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="agent-context-menu window-rail-more-menu" aria-label={t("app.rail.more")}>
          <For each={props.pages} keyed={(page) => page.id}>
            {(page) => (
              <div role="none" class="window-rail-more-row" data-pinned={pinned(page().id) ? "" : undefined}>
                <DropdownMenu.Item
                  onPointerEnter={() => page().preload?.()}
                  onFocus={() => page().preload?.()}
                  onSelectAfterClose={() => trigger && page().open(trigger)}
                >
                  {renderRailPageIcon(page(), "agent-context-icon size-4")}
                  <span>{page().label}</span>
                </DropdownMenu.Item>
                <DropdownMenu.CheckboxItem
                  class="window-rail-more-pin"
                  closeOnSelect={false}
                  checked={pinned(page().id)}
                  onChange={(checked: boolean) => props.onPinChange(page().id, checked)}
                  aria-label={t("app.rail.pinPage", { name: page().label })}
                >
                  <Pin class="agent-context-icon size-4" aria-hidden="true" />
                </DropdownMenu.CheckboxItem>
              </div>
            )}
          </For>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function RailItemsMenu(props: {
  items: readonly { id: PageRailHideableItem; label: string }[];
  hidden: (item: PageRailHideableItem) => boolean;
  onHiddenChange: (item: PageRailHideableItem, hidden: boolean) => void;
  serverResources: boolean;
}) {
  const { t } = useText();
  const hide = (item: { id: PageRailHideableItem; label: string }) => {
    props.onHiddenChange(item.id, true);
    toast(t("app.rail.itemHidden", { name: item.label }), {
      description: t("app.rail.itemHiddenHint"),
      action: { label: t("menu.undo"), onClick: () => props.onHiddenChange(item.id, false) },
    });
  };
  return (
    <ContextMenu.Portal>
      <ContextMenu.Content class="agent-context-menu" aria-label={t("app.rail.label")}>
        <For each={props.items} keyed={(item) => item.id}>
          {(item) => (
            <Show
              when={props.hidden(item().id)}
              fallback={
                <ContextMenu.Item onSelectAfterClose={() => hide(item())}>
                  <EyeOff class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("app.rail.hideItem", { name: item().label })}</span>
                </ContextMenu.Item>
              }
            >
              <ContextMenu.Item onSelectAfterClose={() => props.onHiddenChange(item().id, false)}>
                <Eye class="agent-context-icon size-4" aria-hidden="true" />
                <span>{t("app.rail.showItem", { name: item().label })}</span>
              </ContextMenu.Item>
            </Show>
          )}
        </For>
        <Show when={props.serverResources}>
          <Show
            when={props.hidden("serverResources")}
            fallback={
              <ContextMenu.Item onSelectAfterClose={() => props.onHiddenChange("serverResources", true)}>
                <EyeOff class="agent-context-icon size-4" aria-hidden="true" />
                <span>{t("app.rail.serverResourcesWhenHigh")}</span>
              </ContextMenu.Item>
            }
          >
            <ContextMenu.Item onSelectAfterClose={() => props.onHiddenChange("serverResources", false)}>
              <Eye class="agent-context-icon size-4" aria-hidden="true" />
              <span>{t("app.rail.serverResourcesAlways")}</span>
            </ContextMenu.Item>
          </Show>
        </Show>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  );
}

function RailLogo(props: { variant: AppLogoVariant; href: string | undefined }) {
  const { t } = useText();
  return (
    <div class="window-rail-logo">
      <Show when={props.href} fallback={<AppLogo variant={props.variant} />}>
        {(href) => (
          <MotionTooltip content={t("app.rail.website")}>
            <a
              class="window-rail-logo-link"
              href={href()}
              target="_blank"
              rel="noopener"
              aria-label={t("app.rail.website")}
            >
              <AppLogo variant={props.variant} />
            </a>
          </MotionTooltip>
        )}
      </Show>
    </div>
  );
}

/** Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): the ids of the bottom buttons. */
const USAGE_LIMITS_ID = "usage-limits";
const MARKETPLACE_ID = "marketplace";
const HELP_ID = "help";
/** Upstream's OpenBot credits button (not the media credits rows, `credits:<key>`). */
const CREDITS_ID = "credits";
const SETTINGS_ID = "settings";
const creditsId = (key: string) => `credits:${key}`;

/**
 * Fork: one rail button that can be dragged, with its right-click menu ("Move to server menu",
 * "Reset rail", and the button's own commands).
 */
function RailItemFrame(props: {
  id: string;
  label: string;
  menu: readonly RailMenuItem[];
  offset: number;
  dragging: boolean;
  onPointerDown: (event: PointerEvent, element: HTMLElement) => void;
  children: JSX.Element;
}) {
  const [menuOpen, setMenuOpen] = createSignal(false);
  let element: HTMLElement | undefined;
  return (
    <ContextMenu.Root modal={false} onOpenChange={setMenuOpen}>
      <ContextMenu.Trigger
        as="div"
        class="window-rail-item"
        data-rail-item={props.id}
        data-rail-dragging={props.dragging ? "" : undefined}
        style={{ "--rail-drag-y": `${props.offset}px` }}
        ref={(trigger: HTMLElement) => {
          element = trigger;
          trigger.addEventListener("pointerdown", (event) => props.onPointerDown(event, trigger), true);
        }}
      >
        <RailItemMenuOpen value={menuOpen}>{props.children}</RailItemMenuOpen>
      </ContextMenu.Trigger>
      <RailContextMenu
        label={props.label}
        items={props.menu}
        button={() => element?.querySelector<HTMLElement>(".window-rail-button") ?? element}
      />
    </ContextMenu.Root>
  );
}

export function PageRail(props: PageRailProps) {
  const { t, format } = useText();
  // Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): a stale row (its read failed) stays,
  // with its last known windows or an "Offline" note, so an account never drops out on a network error. A
  // failed read with no reading yet keeps upstream's "Could not read usage" row.
  const usageRows = createMemo(() =>
    props.usageRows.filter((row) => row.reportsUsage && (row.windows.length > 0 || row.stale || row.readFailed)),
  );
  const pages = createMemo((): RailPage[] => {
    const list: RailPage[] = [];
    const { onWorkflows, onTasks, onSchedule } = props;
    const onDashboard = props.onDashboard;
    if (onDashboard) {
      const onDashboardWindow = props.onDashboardWindow;
      list.push({
        id: "dashboard",
        label: t("app.rail.dashboard"),
        open: onDashboard,
        menu: onDashboardWindow && [
          { label: t("dashboard.page.openWindow"), icon: AppWindow, open: () => onDashboardWindow() },
        ],
      });
    }
    if (onWorkflows) {
      list.push({
        id: "workflows",
        label: t("app.rail.workflows"),
        open: () => onWorkflows(),
        preload: props.onPreloadWorkflows,
      });
    }
    if (onTasks) {
      list.push({ id: "tasks", label: t("app.rail.tasks"), open: onTasks });
    }
    if (onSchedule) {
      list.push({
        id: "schedule",
        label: t("app.rail.schedule"),
        open: onSchedule,
      });
    }
    list.push({ id: "usage", label: t("app.rail.usage"), open: props.onUsage });
    const onLibrary = props.onLibrary;
    if (onLibrary) {
      list.push({ id: "library", label: t("app.rail.library"), open: onLibrary });
    }
    const onProviders = props.onProviders;
    if (onProviders) {
      list.push({ id: "providers", label: t("app.rail.providers"), open: onProviders });
    }
    const onCrm = props.onCrm;
    if (onCrm) {
      const onConnectors = props.onCrmConnectors;
      list.push({
        id: "crm",
        label: t("app.rail.crm"),
        open: onCrm,
        menu: onConnectors && [{ label: t("crm.connectors.title"), icon: Plug, open: onConnectors }],
      });
    }
    const onApps = props.onApps; // Fork (docs/fork/FEATURES.md #123)
    if (onApps) list.push({ id: "apps", label: t("app.rail.apps"), icon: AppWindow, open: onApps });
    const onPlannerPage = props.onPlannerPage; // Fork (docs/fork/FEATURES.md #146)
    if (onPlannerPage)
      for (const page of PLANNER_RAIL_PAGES)
        list.push({
          id: page.id,
          label: t(page.label),
          icon: page.icon,
          open: (button) => onPlannerPage(page.id, button),
        });
    const onEmail = props.onEmail;
    if (onEmail) {
      const onEmailWindow = props.onEmailWindow;
      list.push({
        id: "email",
        label: t("app.rail.email"),
        open: onEmail,
        menu: onEmailWindow && [{ label: t("email.page.openWindow"), icon: AppWindow, open: () => onEmailWindow() }],
      });
    }
    return list;
  });

  // Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu").
  const [ownLayout, setOwnLayout] = createSignal<RailLayout>(EMPTY_RAIL_LAYOUT);
  const layout = () => props.railLayout ?? ownLayout();
  const setLayout = (next: RailLayout) => {
    if (props.onRailLayoutChange) props.onRailLayoutChange(next);
    else setOwnLayout(next);
  };
  const [host, setHost] = createSignal<RailOverflowHost | undefined>(undefined, { ownedWrite: true });
  const overflow = () => host() !== undefined;
  const [helpSubmenu, setHelpSubmenu] = createSignal<RailSubmenu | null>(null, { ownedWrite: true });
  const [announcement, setAnnouncement] = createSignal("");
  const usageShown = () => usageRows().length > 0 || (props.customAgentUsage?.length ?? 0) > 0;
  // Upstream: Credits, Marketplace and Help can be hidden from the rail's right-click menu. A hidden one
  // shows neither on the rail nor in the server menu.
  const shown = (item: PageRailHideableItem) => !props.hiddenItems?.includes(item);
  const serverResourcesAlwaysChange = () => {
    const onHiddenChange = props.onHiddenChange;
    return onHiddenChange ? (always: boolean) => onHiddenChange("serverResources", !always) : undefined;
  };
  const hideableItems = () => [
    ...(props.onCredits ? [{ id: "credits" as const, label: t("app.rail.credits") }] : []),
    ...(props.onMarketplace ? [{ id: "marketplace" as const, label: t("app.rail.marketplace") }] : []),
    { id: "help" as const, label: t("app.help.label") },
  ];
  const isHideable = (id: string): id is PageRailHideableItem => PAGE_RAIL_HIDEABLE_ITEMS.some((item) => item === id);
  function hideItem(item: PageRailHideableItem, label: string): void {
    const onHiddenChange = props.onHiddenChange;
    if (!onHiddenChange) return;
    onHiddenChange(item, true);
    toast(t("app.rail.itemHidden", { name: label }), {
      description: t("app.rail.itemHiddenHint"),
      action: { label: t("menu.undo"), onClick: () => onHiddenChange(item, false) },
    });
  }
  const usageLow = () =>
    usageRows().some((row) => row.windows.some((window) => usageTone(window.remainingPercent) === "critical"));
  const specs = createMemo((): RailItemSpec[] => [
    ...pages().map((page) => ({ id: page.id, zone: "top" as const, hidden: !props.pinned.includes(page.id) })),
    ...(usageShown() ? [{ id: USAGE_LIMITS_ID, zone: "bottom" as const }] : []),
    ...(props.mediaCredits ?? []).map((row) => ({ id: creditsId(row.key), zone: "bottom" as const })),
    ...(props.onCredits && shown("credits") ? [{ id: CREDITS_ID, zone: "bottom" as const }] : []),
    ...(props.onMarketplace && shown("marketplace") ? [{ id: MARKETPLACE_ID, zone: "bottom" as const }] : []),
    ...(shown("help") ? [{ id: HELP_ID, zone: "bottom" as const }] : []),
    { id: SETTINGS_ID, zone: "bottom" as const },
  ]);
  const resolved = createMemo(() => resolveRailLayout(layout(), specs(), { overflow: overflow() }));
  const onRail = (page: PageRailPinnablePage) => props.pinned.includes(page) && !resolved().server.includes(page);

  const rows = createMemo(() => {
    const byId = new Map<string, RailOverflowRow>();
    for (const page of pages()) {
      byId.set(page.id, {
        id: page.id,
        label: page.label,
        icon: (className) => renderRailPageIcon(page, className),
        badge: false,
        open: page.open,
      });
    }
    if (usageShown()) {
      byId.set(USAGE_LIMITS_ID, {
        id: USAGE_LIMITS_ID,
        label: t("app.rail.usageLimits"),
        icon: (className) => <Gauge class={className} aria-hidden="true" />,
        badge: usageLow(),
        open: props.onUsage,
      });
    }
    for (const row of props.mediaCredits ?? []) {
      byId.set(creditsId(row.key), {
        id: creditsId(row.key),
        label: row.name,
        icon: (className) => <ProviderLogo provider={row.provider} class={`${className} window-rail-credits-logo`} />,
        badge: mediaCreditsTone(row) === "critical",
        trailing: format.compact(row.available),
        open: () => props.onMediaCredits?.(row.provider),
      });
    }
    const onCredits = props.onCredits;
    if (onCredits) {
      const balance = props.creditBalance;
      byId.set(CREDITS_ID, {
        id: CREDITS_ID,
        label: t("app.rail.credits"),
        icon: (className) => <CreditIcon class={className} />,
        badge: false,
        trailing: balance === undefined ? undefined : format.compact(balance),
        open: () => onCredits(),
      });
    }
    const onMarketplace = props.onMarketplace;
    if (onMarketplace) {
      byId.set(MARKETPLACE_ID, {
        id: MARKETPLACE_ID,
        label: t("app.rail.marketplace"),
        icon: (className) => <RailIcon name="marketplace" class={className} />,
        badge: false,
        open: () => onMarketplace(),
      });
    }
    byId.set(HELP_ID, {
      id: HELP_ID,
      label: t("app.help.label"),
      icon: (className) => <RailIcon name="help" class={className} />,
      badge: false,
      submenu: helpSubmenu() ?? undefined,
    });
    byId.set(SETTINGS_ID, {
      id: SETTINGS_ID,
      label: t("app.rail.settings"),
      icon: (className) => <RailIcon name="settings" class={className} />,
      badge: Boolean(props.settingsNotice),
      notice: props.settingsNotice ? t("app.rail.settingsNotice", { notice: props.settingsNotice }) : undefined,
      open: props.onSettings,
    });
    return byId;
  });
  const serverRows = createMemo(() =>
    resolved().server.flatMap((id) => {
      const row = rows().get(id);
      return row ? [row] : [];
    }),
  );

  const announce = (text: string) => {
    setAnnouncement("");
    queueMicrotask(() => setAnnouncement(text));
  };
  const labelOf = (id: string) => rows().get(id)?.label ?? id;

  function commit(id: string, place: RailPlace, index?: number): void {
    setLayout(moveRailItem(layout(), resolved(), id, { place, index }));
    if (place !== "server" && isPinnablePage(id) && !props.pinned.includes(id)) props.onPinChange(id, true);
    announce(t(place === "server" ? "app.rail.movedToServerMenu" : "app.rail.movedToRail", { name: labelOf(id) }));
  }

  const drag = createRailDrag({
    nav: () => nav,
    resolved,
    host,
    overflow,
    opensOnPress: (id) => id === HELP_ID,
    commit: (id, target) => commit(id, target.place, target.index),
  });
  onCleanup(() => drag.dispose());

  function moveToServer(id: string): void {
    drag.animateChange(() => commit(id, "server"), { leaving: id });
  }

  function moveToRail(id: string): void {
    drag.animateChange(
      () => {
        setLayout(restoreRailItem(layout(), id));
        if (isPinnablePage(id) && !props.pinned.includes(id)) props.onPinChange(id, true);
      },
      { entering: id },
    );
    announce(t("app.rail.movedToRail", { name: labelOf(id) }));
  }

  function resetRail(): void {
    drag.animateChange(
      () => {
        if (props.onRailReset) props.onRailReset();
        else setLayout(EMPTY_RAIL_LAYOUT);
      },
      { entering: "*" },
    );
    announce(t("app.rail.resetDone"));
  }

  function pinChange(page: PageRailPinnablePage, pinned: boolean): void {
    if (pinned && resolved().server.includes(page)) setLayout(restoreRailItem(layout(), page));
    props.onPinChange(page, pinned);
  }

  const itemMenu = (id: string, own: readonly RailMenuItem[] = []): RailMenuItem[] => [
    ...own,
    ...(isPinnablePage(id)
      ? [{ label: t("sidebar.unpin"), icon: PinOff, open: () => props.onPinChange(id, false) }]
      : []),
    ...(overflow() ? [{ label: t("app.rail.moveToServerMenu"), icon: Server, open: () => moveToServer(id) }] : []),
    ...(isHideable(id) && props.onHiddenChange
      ? [
          {
            label: t("app.rail.hideItem", { name: labelOf(id) }),
            icon: EyeOff,
            open: () => hideItem(id, labelOf(id)),
          },
        ]
      : []),
    { label: t("app.rail.resetRail"), icon: RotateCcw, open: resetRail, separated: true },
  ];

  const overflowContext: RailOverflow = {
    rows: serverRows,
    badge: () => serverRows().some((row) => row.badge),
    dropActive: drag.dropOnServer,
    received: drag.received,
    draggingRow: () => (drag.draggingKind() === "menu" ? drag.draggingId() : null),
    rowOffset: drag.rowOffset,
    registerHost: (next) => {
      setHost(next);
      return () => {
        if (host() === next) setHost(undefined);
      };
    },
    rowPointerDown: (event, id, row) => drag.pointerDown(event, id, "menu", row),
    moveToRail,
    moveToRailLabel: (row) => t("app.rail.moveNamedToRail", { name: row.label }),
  };

  const frame = (id: string, label: string, content: () => JSX.Element, own?: readonly RailMenuItem[]) => (
    <RailItemFrame
      id={id}
      label={label}
      menu={itemMenu(id, own)}
      offset={drag.offset(id)}
      dragging={drag.draggingId() === id && drag.draggingKind() === "rail"}
      onPointerDown={(event, element) => drag.pointerDown(event, id, "rail", element)}
    >
      {content()}
    </RailItemFrame>
  );

  /** The rail button of one id, read from the props each time they change. */
  const railItem = (id: string): JSX.Element => {
    if (isPinnablePage(id)) {
      const page = () => pages().find((candidate) => candidate.id === id);
      return (
        <Show when={page()}>
          {(shown) =>
            frame(
              id,
              shown().label,
              () => (
                <RailButton
                  label={shown().label}
                  current={props.current === id}
                  onClick={(button) => shown().open(button)}
                  onPreload={shown().preload}
                >
                  {renderRailPageIcon(shown())}
                </RailButton>
              ),
              shown().menu,
            )
          }
        </Show>
      );
    }
    if (id === USAGE_LIMITS_ID) {
      return frame(id, t("app.rail.usageLimits"), () => (
        <UsageButton
          rows={usageRows()}
          customAgents={props.customAgentUsage ?? []}
          notice={usageLow()}
          pace={props.usagePace}
          onOpen={props.onUsage}
        />
      ));
    }
    if (id.startsWith("credits:")) {
      const row = () => (props.mediaCredits ?? []).find((candidate) => creditsId(candidate.key) === id);
      return (
        <Show when={row()}>
          {(shown) =>
            frame(id, shown().name, () => (
              <MediaCreditsButton row={shown()} onOpen={() => props.onMediaCredits?.(shown().provider)} />
            ))
          }
        </Show>
      );
    }
    if (id === CREDITS_ID) {
      return frame(id, t("app.rail.credits"), () => (
        <CreditsRailButton
          balance={props.creditBalance}
          welcome={props.creditWelcome}
          current={props.current === "credits"}
          agents={props.creditAgents}
          onAgentsChange={props.onCreditAgentsChange}
          ask={props.creditAsk}
          onAskChange={props.onCreditAskChange}
          walletName={props.creditWalletName}
          onMove={props.onCreditMove}
          onOpenPrices={props.onCreditPrices}
          creditModels={props.creditModels}
          onOpen={() => props.onCredits?.()}
        />
      ));
    }
    if (id === MARKETPLACE_ID) {
      return frame(id, t("app.rail.marketplace"), () => (
        <RailButton
          label={t("app.rail.marketplace")}
          current={props.current === "marketplace"}
          onClick={() => props.onMarketplace?.()}
        >
          <RailIcon name="marketplace" />
        </RailButton>
      ));
    }
    if (id === HELP_ID) return frame(id, t("app.help.label"), () => props.help);
    if (id === SETTINGS_ID) {
      return frame(id, t("app.rail.settings"), () => (
        <RailButton
          label={
            props.settingsNotice
              ? t("app.rail.settingsNotice", { notice: props.settingsNotice })
              : t("app.rail.settings")
          }
          current={props.current === "settings"}
          notice={Boolean(props.settingsNotice)}
          onClick={props.onSettings}
        >
          <RailIcon name="settings" />
        </RailButton>
      ));
    }
    return null;
  };

  let nav: HTMLElement | undefined;
  return (
    <RailOverflowProvider value={overflowContext}>
      {/* Upstream: right-click the rail's empty space to hide or show Credits, Marketplace and Help. */}
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger
          as="nav"
          class="window-rail"
          aria-label={t("app.rail.label")}
          hidden={props.hidden}
          disabled={!props.onHiddenChange}
          ref={(element: HTMLElement) => {
            nav = element;
          }}
        >
          <Show when={props.logo}>{(logo) => <RailLogo variant={logo().variant} href={logo().href} />}</Show>
          <div class="window-rail-group" data-motion-group="">
            <RailItemFrame
              id="agents"
              label={t("app.rail.agents")}
              menu={[{ label: t("app.rail.resetRail"), icon: RotateCcw, open: resetRail }]}
              offset={0}
              dragging={false}
              onPointerDown={() => undefined}
            >
              <RailButton label={t("app.rail.agents")} current={props.current === "agents"} onClick={props.onAgents}>
                <RailIcon name="agents" />
              </RailButton>
            </RailItemFrame>
            <For each={resolved().top}>{(id) => railItem(id)}</For>
            <div class="window-rail-item" data-rail-fixed="more" style={{ "--rail-drag-y": `${drag.moreOffset()}px` }}>
              <RailMoreMenu pages={pages()} current={props.current} onRail={onRail} onPinChange={pinChange} />
            </div>
          </div>
          <div class="window-rail-end">
            <div class="window-rail-group" data-motion-group="">
              <Show when={props.serverResources}>
                {(resources) => (
                  <RailServerResources
                    resources={resources()}
                    always={shown("serverResources")}
                    onAlwaysChange={serverResourcesAlwaysChange()}
                  />
                )}
              </Show>
              <For each={resolved().bottom}>{(id) => railItem(id)}</For>
            </div>
            <div class="window-rail-server-slot">{props.server}</div>
          </div>
          <Show when={resolved().server.includes(HELP_ID)}>
            <div hidden>
              <RailParkedProvider value={{ setSubmenu: setHelpSubmenu }}>{props.help}</RailParkedProvider>
            </div>
          </Show>
          <div class="sr-only" aria-live="polite">
            {announcement()}
          </div>
        </ContextMenu.Trigger>
        <Show when={props.onHiddenChange}>
          {(onHiddenChange) => (
            <RailItemsMenu
              items={hideableItems()}
              hidden={(item) => !shown(item)}
              onHiddenChange={(item, hidden) => onHiddenChange()(item, hidden)}
              serverResources={props.serverResources != null}
            />
          )}
        </Show>
      </ContextMenu.Root>
    </RailOverflowProvider>
  );
}
