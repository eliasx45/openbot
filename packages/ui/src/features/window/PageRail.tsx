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
import { CreditsRailChip, type CreditsRailChipProps } from "../credits/CreditsRailChip";
import type { CreditsRailMenu } from "../credits/credits-store";
import { createRailDrag } from "./createRailDrag";
import { PLANNER_RAIL_PAGES } from "./planner-rail-pages";
import { RailIcon } from "./RailIcon";
import {
  RailServerResources,
  type RailServerResourcesData,
  RailServerResourcesDetails,
  serverResourcesHigh,
  serverResourcesKnown,
  serverResourcesSummary,
} from "./RailServerResources";
import { RailUsage, usageRingLayout } from "./RailUsage";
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

export interface RailMenuItem {
  label: string;
  icon: typeof AppWindow;
  open: (button: HTMLElement) => void;
  /** Fork: a line above the item. */
  separated?: boolean | undefined;
}

/**
 * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): a single descriptor for any
 * button in the bottom section of the page rail. Built-in footer buttons and any future buttons passed
 * via `PageRailProps.footerItems` flow through this shape, so drag-and-drop, right-click "Move to server
 * menu", server-menu rows, badges, submenus, and saved-layout persistence work automatically.
 */
export interface PageRailFooterItem {
  /** Stable id saved in `RailLayout`. */
  id: string;
  /** Label shown in the server menu row and screen-reader announcements. */
  label: string;
  /** Icon shown when this button is listed in the server menu. */
  icon: (className: string) => JSX.Element;
  /** Renders the button on the rail. */
  render: () => JSX.Element;
  /** When true, omitted from the rail unless explicitly moved into the server menu. */
  hidden?: boolean | undefined;
  /** Carries a notice dot onto the row and onto the server button while moved there. */
  badge?: boolean | undefined;
  /** Spoken notice text for the server button's accessible label when `badge` is true. */
  notice?: string | undefined;
  /** Short trailing text shown on the right of the server menu row. */
  trailing?: string | undefined;
  /** Action when activated from the server menu (`anchor` is the server button). */
  open?: ((anchor: HTMLElement) => void) | undefined;
  /** Submenu shown in the server menu instead of a plain click row. */
  submenu?: RailSubmenu | undefined;
  /** Extra right-click menu items for this button (shown above "Move to server menu"). */
  menu?: readonly RailMenuItem[] | undefined;
  /** True if pointerdown immediately opens a menu (like DropdownMenu), so drag holds press. */
  opensOnPress?: boolean | undefined;
  /** Optional hidden mount while the item is parked in the server menu (e.g. HelpMenu). */
  renderParked?: (() => JSX.Element) | undefined;
  /** Called when the item is moved back onto the rail (e.g. to ensure it stays visible). */
  onRestoreToRail?: (() => void) | undefined;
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
  suppressTooltip?: boolean;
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
        <MotionTooltip content={props.label} suppressed={menuOpen() || props.suppressTooltip === true}>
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
  | "game-studio"
  | "providers"
  | "crm"
  | "apps" // Fork (docs/fork/FEATURES.md #123)
  | PlannerPage // Fork (docs/fork/FEATURES.md #146)
  | "tables"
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
  "game-studio",
  "providers",
  "crm",
  "apps", // Fork (docs/fork/FEATURES.md #123)
  ...PLANNER_PAGES, // Fork (docs/fork/FEATURES.md #146)
  "tables",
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
  onRefreshUsage?: ((provider: AccountUsageProviderRow["provider"]) => Promise<void>) | undefined;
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
  onPreloadUsage?: (() => void) | undefined;
  onLibrary?: ((button: HTMLElement) => void) | undefined;
  onPreloadLibrary?: (() => void) | undefined;
  onGameStudio?: ((button: HTMLElement) => void) | undefined;
  onProviders?: ((button: HTMLElement) => void) | undefined;
  onCrm?: ((button: HTMLElement) => void) | undefined;
  onCrmConnectors?: ((button: HTMLElement) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #123): the saved apps page. */
  onApps?: ((button: HTMLElement) => void) | undefined;
  /** Fork (docs/fork/FEATURES.md #146): the planner pages, only while "Planner (preview)" is on. */
  onPlannerPage?: ((page: PlannerPage, button: HTMLElement) => void) | undefined;
  onTables?: ((button: HTMLElement) => void) | undefined;
  onEmail?: ((button: HTMLElement) => void) | undefined;
  onEmailWindow?: (() => void) | undefined;
  emailNotice?: boolean | undefined;
  onMarketplace?: (() => void) | undefined;
  onCredits?: (() => void) | undefined;
  creditWallet?: CreditsRailMenu | null | undefined;
  creditAgents?: boolean | undefined;
  onCreditAgentsChange?: ((agents: boolean) => void) | undefined;
  creditAsk?: boolean | undefined;
  onCreditAskChange?: ((ask: boolean) => void) | undefined;
  onCreditMove?: CreditsRailChipProps["onMove"];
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
  /** Fork: additional bottom-rail buttons; each automatically supports moving to/from the server menu. */
  footerItems?: readonly PageRailFooterItem[] | undefined;
}

type StandardRailIconName = Parameters<typeof RailIcon>[0]["name"];

interface StandardRailPage {
  id: StandardRailIconName & PageRailPinnablePage;
  label: string;
  icon?: undefined;
  notice?: string | undefined;
  open: (button: HTMLElement) => void;
  preload?: (() => void) | undefined;
  menu?: readonly RailMenuItem[] | undefined;
}

interface CustomIconRailPage {
  notice?: string | undefined;
  id: PageRailPinnablePage;
  label: string;
  icon: typeof AppWindow;
  open: (button: HTMLElement) => void;
  preload?: (() => void) | undefined;
  menu?: readonly RailMenuItem[] | undefined;
}

type RailPage = StandardRailPage | CustomIconRailPage;

function renderRailPageIcon(
  page: Pick<RailPage, "id" | "icon"> &
    (Pick<StandardRailPage, "id" | "icon"> | Pick<CustomIconRailPage, "id" | "icon">),
  className?: string,
): JSX.Element {
  return page.icon ? (
    <Dynamic component={page.icon} class={className} aria-hidden="true" />
  ) : (
    <RailIcon name={page.id} class={className} />
  );
}

function RailMoreMenu(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pages: readonly RailPage[];
  current: PageRailPage | null;
  pinned: readonly PageRailPinnablePage[];
  shown: readonly PageRailPinnablePage[];
  onPinChange: (page: PageRailPinnablePage, pinned: boolean) => void;
}) {
  const { t } = useText();
  let trigger: HTMLElement | undefined;
  let anchor: DOMRect | undefined;
  const changeOpen = (next: boolean) => {
    anchor = next ? trigger?.getBoundingClientRect() : undefined;
    props.onOpenChange(next);
  };
  const pinned = (page: PageRailPinnablePage) => props.pinned.includes(page);
  const currentInMenu = () => props.pages.some((page) => page.id === props.current && !props.shown.includes(page.id));
  const hiddenNotice = () =>
    props.pages.find((page) => pinned(page.id) && !props.shown.includes(page.id) && page.notice);
  const label = () => [t("app.rail.more"), hiddenNotice()?.notice].filter(Boolean).join(" · ");
  return (
    <DropdownMenu.Root
      placement="right-start"
      gutter={10}
      onOpenChange={changeOpen}
      getAnchorRect={(element?: HTMLElement) => anchor ?? element?.getBoundingClientRect()}
    >
      <MotionTooltip content={label()} suppressed={props.open}>
        <DropdownMenu.Trigger
          ref={(element: HTMLElement) => {
            trigger = element;
          }}
          class="window-rail-button"
          aria-label={label()}
          aria-current={currentInMenu() ? "page" : undefined}
        >
          <RailIcon name="more" />
          <Show when={hiddenNotice()}>
            <span class="window-rail-notice" aria-hidden="true" />
          </Show>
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
                  <span>{page().notice ?? page().label}</span>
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
const SERVER_RESOURCES_ID = "server-resources";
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
  const [moreOpen, setMoreOpen] = createSignal(false);
  const [pageSlots, setPageSlots] = createSignal(Number.POSITIVE_INFINITY);

  let nav: HTMLElement | undefined;
  let pageGroup: HTMLElement | undefined;
  let railEnd: HTMLElement | undefined;
  let endGroup: HTMLElement | undefined;
  onSettled(() => {
    if (!nav || !pageGroup || !railEnd || !endGroup) return;
    const [rail, pagesBox, endBox, end] = [nav, pageGroup, railEnd, endGroup];
    const measure = () => {
      const button = end.lastElementChild ?? pagesBox.lastElementChild;
      if (!(button instanceof HTMLElement) || rail.hidden) return;
      const slot = button.offsetHeight + (Number.parseFloat(getComputedStyle(pagesBox).rowGap) || 0);
      if (slot <= 0) return;
      const pagesWithoutPinned = pagesBox.offsetHeight - shownTop().length * slot;
      const height =
        rail.getBoundingClientRect().bottom -
        Number.parseFloat(getComputedStyle(rail).paddingBlockEnd) -
        pagesBox.getBoundingClientRect().top -
        12;
      const pinnedRoom = height - pagesWithoutPinned - endBox.offsetHeight;
      const pinnedFit = Math.max(0, Math.min(pinnedTop().length, Math.floor(pinnedRoom / slot)));
      setPageSlots(pinnedFit === pinnedTop().length ? Number.POSITIVE_INFINITY : pinnedFit);
    };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    for (const element of [rail, pagesBox, endBox]) observer.observe(element);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  });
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
    list.push({ id: "usage", label: t("app.rail.usage"), open: props.onUsage, preload: props.onPreloadUsage });
    const onLibrary = props.onLibrary;
    if (onLibrary) {
      list.push({ id: "library", label: t("app.rail.library"), open: onLibrary, preload: props.onPreloadLibrary });
    }
    const onGameStudio = props.onGameStudio;
    if (onGameStudio) {
      list.push({ id: "game-studio", label: t("app.rail.gameStudio"), open: onGameStudio });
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
    const onTables = props.onTables;
    if (onTables) list.push({ id: "tables", label: t("sharedTable.title"), open: onTables });
    const onEmail = props.onEmail;
    if (onEmail) {
      const onEmailWindow = props.onEmailWindow;
      list.push({
        id: "email",
        label: t("app.rail.email"),
        notice: props.emailNotice ? t("app.rail.emailNotice") : undefined,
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
  const [serverResourcesOpen, setServerResourcesOpen] = createSignal(false);
  const serverResourcesWithOpen = () => {
    const resources = props.serverResources;
    if (!resources) return null;
    return {
      ...resources,
      onOpenChange: (open: boolean) => {
        setServerResourcesOpen(open);
        resources.onOpenChange(open);
      },
    };
  };
  const usageLow = () =>
    usageRows().some((row) => row.windows.some((window) => usageTone(window.remainingPercent) === "critical"));

  // Stable render functions for built-in bottom items so reactive prop ticks (e.g. live CPU/RAM
  // metrics or usage updates) update in place without remounting buttons or closing open popovers.
  const renderServerResources = () => (
    <Show when={serverResourcesWithOpen()}>
      {(resources) => (
        <RailServerResources
          resources={resources()}
          always={shown("serverResources")}
          onAlwaysChange={serverResourcesAlwaysChange()}
          forceShow
        />
      )}
    </Show>
  );
  // Keep the draggable usage item as one slot, grouping providers in the overflow card.
  const ringLayout = createMemo(() => usageRingLayout(props.usageRows, 1));
  const renderUsageLimits = () => (
    <Show
      when={
        props.onRefreshUsage &&
        !props.customAgentUsage?.length &&
        !usageRows().some((row) => row.stale) &&
        (ringLayout().shown.length || ringLayout().more.length)
      }
      fallback={
        <UsageButton
          rows={usageRows()}
          customAgents={props.customAgentUsage ?? []}
          notice={usageLow()}
          pace={props.usagePace}
          onOpen={props.onUsage}
        />
      }
    >
      <RailUsage
        groups={ringLayout().more.length ? ringLayout().more : ringLayout().shown}
        overflow={ringLayout().more.length > 0}
        pace={props.usagePace}
        onOpen={props.onUsage}
        onRefresh={props.onRefreshUsage}
      />
    </Show>
  );
  const renderCredits = () => (
    <Show
      when={props.creditWallet}
      fallback={
        <RailButton
          label={t("app.rail.credits")}
          class="credit-rail-icon"
          current={props.current === "credits"}
          onClick={() => props.onCredits?.()}
        >
          <span class="credit-rail-tile">
            <CreditIcon />
          </span>
        </RailButton>
      }
    >
      {(wallet) => (
        <CreditsRailChip
          wallet={wallet()}
          current={props.current === "credits"}
          agents={props.creditAgents}
          onAgentsChange={props.onCreditAgentsChange}
          ask={props.creditAsk}
          onAskChange={props.onCreditAskChange}
          onMove={props.onCreditMove}
          onOpenPrices={props.onCreditPrices}
          creditModels={props.creditModels}
          onBuy={() => props.onCredits?.()}
        />
      )}
    </Show>
  );
  const renderMarketplace = () => (
    <RailButton
      label={t("app.rail.marketplace")}
      current={props.current === "marketplace"}
      onClick={() => props.onMarketplace?.()}
    >
      <RailIcon name="marketplace" />
    </RailButton>
  );
  const renderHelp = () => props.help;
  const renderHelpParked = () => (
    <RailParkedProvider value={{ setSubmenu: setHelpSubmenu }}>{props.help}</RailParkedProvider>
  );
  const renderSettings = () => (
    <RailButton
      label={
        props.settingsNotice ? t("app.rail.settingsNotice", { notice: props.settingsNotice }) : t("app.rail.settings")
      }
      current={props.current === "settings"}
      notice={Boolean(props.settingsNotice)}
      onClick={props.onSettings}
    >
      <RailIcon name="settings" />
    </RailButton>
  );
  const mediaCreditRenderers = new Map<string, () => JSX.Element>();
  const renderMediaCredit = (id: string) => {
    let fn = mediaCreditRenderers.get(id);
    if (!fn) {
      fn = () => {
        const row = () => (props.mediaCredits ?? []).find((candidate) => creditsId(candidate.key) === id);
        return (
          <Show when={row()}>
            {(shownRow) => (
              <MediaCreditsButton row={shownRow()} onOpen={() => props.onMediaCredits?.(shownRow().provider)} />
            )}
          </Show>
        );
      };
      mediaCreditRenderers.set(id, fn);
    }
    return fn;
  };

  // Fork: single unified descriptor list for every bottom-rail button (built-in + `props.footerItems`).
  // Any future bottom-rail button added here or via `props.footerItems` automatically gets drag/drop,
  // right-click "Move to server menu", server-menu rows/badges/submenus, and saved-layout persistence.
  const bottomItems = createMemo((): PageRailFooterItem[] => {
    const list: PageRailFooterItem[] = [];
    const resources = props.serverResources;
    if (resources && serverResourcesKnown(resources.metrics)) {
      const high = serverResourcesHigh(resources.metrics);
      const always = shown("serverResources");
      const alwaysChange = serverResourcesAlwaysChange();
      list.push({
        id: SERVER_RESOURCES_ID,
        label: t("app.rail.serverResources"),
        icon: (className) => <Gauge class={className} aria-hidden="true" />,
        render: renderServerResources,
        hidden: !(always || high || serverResourcesOpen()),
        badge: high,
        trailing: serverResourcesSummary(resources.metrics, (ratio) => format.percent(ratio)),
        submenu: {
          contentClass: "ui-popover-menu-surface context-meter-popover usage-machine-popover",
          onOpenChange: (open) => resources.onOpenChange(open),
          items: () => (
            <Show when={props.serverResources}>
              {(current) => (
                <RailServerResourcesDetails
                  resources={current()}
                  always={shown("serverResources")}
                  onAlwaysChange={serverResourcesAlwaysChange()}
                  popoverTitle={false}
                />
              )}
            </Show>
          ),
        },
        menu: alwaysChange
          ? [
              {
                label: always ? t("app.rail.serverResourcesWhenHigh") : t("app.rail.serverResourcesAlways"),
                icon: always ? EyeOff : Eye,
                open: () => alwaysChange(!always),
              },
            ]
          : undefined,
        onRestoreToRail: () => {
          if (!shown("serverResources") && !serverResourcesHigh(resources.metrics)) {
            props.onHiddenChange?.("serverResources", false);
          }
        },
      });
    }
    if (usageShown()) {
      list.push({
        id: USAGE_LIMITS_ID,
        label: t("app.rail.usageLimits"),
        icon: (className) => <Gauge class={className} aria-hidden="true" />,
        render: renderUsageLimits,
        badge: usageLow(),
        open: props.onUsage,
      });
    }
    for (const row of props.mediaCredits ?? []) {
      const id = creditsId(row.key);
      list.push({
        id,
        label: row.name,
        icon: (className) => <ProviderLogo provider={row.provider} class={`${className} window-rail-credits-logo`} />,
        render: renderMediaCredit(id),
        badge: mediaCreditsTone(row) === "critical",
        trailing: format.compact(row.available),
        open: () => props.onMediaCredits?.(row.provider),
      });
    }
    const onCredits = props.onCredits;
    if (onCredits && shown("credits")) {
      const balance = props.creditWallet?.balance;
      list.push({
        id: CREDITS_ID,
        label: t("app.rail.credits"),
        icon: (className) => <CreditIcon class={className} />,
        render: renderCredits,
        badge: false,
        trailing: balance === undefined ? undefined : format.compact(balance),
        open: () => onCredits(),
      });
    }
    const onMarketplace = props.onMarketplace;
    if (onMarketplace && shown("marketplace")) {
      list.push({
        id: MARKETPLACE_ID,
        label: t("app.rail.marketplace"),
        icon: (className) => <RailIcon name="marketplace" class={className} />,
        render: renderMarketplace,
        badge: false,
        open: () => onMarketplace(),
      });
    }
    if (shown("help")) {
      list.push({
        id: HELP_ID,
        label: t("app.help.label"),
        icon: (className) => <RailIcon name="help" class={className} />,
        render: renderHelp,
        badge: false,
        submenu: helpSubmenu() ?? undefined,
        opensOnPress: true,
        renderParked: renderHelpParked,
      });
    }
    list.push({
      id: SETTINGS_ID,
      label: t("app.rail.settings"),
      icon: (className) => <RailIcon name="settings" class={className} />,
      render: renderSettings,
      badge: Boolean(props.settingsNotice),
      notice: props.settingsNotice ? t("app.rail.settingsNotice", { notice: props.settingsNotice }) : undefined,
      open: props.onSettings,
    });
    for (const extra of props.footerItems ?? []) list.push(extra);
    return list;
  });
  const bottomItemsById = createMemo(() => new Map(bottomItems().map((item) => [item.id, item])));

  const specs = createMemo((): RailItemSpec[] => [
    ...pages().map((page) => ({ id: page.id, zone: "top" as const, hidden: !props.pinned.includes(page.id) })),
    ...bottomItems().map((item) => ({
      id: item.id,
      zone: "bottom" as const,
      ...(item.hidden ? { hidden: true } : {}),
    })),
  ]);
  const resolved = createMemo(() => resolveRailLayout(layout(), specs(), { overflow: overflow() }));
  const pinnedTop = createMemo(() => resolved().top.filter(isPinnablePage));
  const shownTop = createMemo(() => pinnedTop().slice(0, pageSlots()));
  const shownTopItems = createMemo(() => resolved().top.filter((id) => !isPinnablePage(id) || shownTop().includes(id)));
  const pinnedBottom = createMemo(() => resolved().bottom.filter(isPinnablePage));

  const rows = createMemo(() => {
    const byId = new Map<string, RailOverflowRow>();
    for (const page of pages()) {
      byId.set(page.id, {
        id: page.id,
        label: page.label,
        icon: (className) => renderRailPageIcon(page, className),
        badge: Boolean(page.notice),
        notice: page.notice,
        open: page.open,
      });
    }
    for (const item of bottomItems()) {
      byId.set(item.id, {
        id: item.id,
        label: item.label,
        icon: item.icon,
        badge: Boolean(item.badge),
        notice: item.notice,
        trailing: item.trailing,
        open: item.open,
        submenu: item.submenu,
      });
    }
    return byId;
  });
  const serverRows = createMemo(() =>
    resolved().server.flatMap((id) => {
      const row = rows().get(id);
      return row ? [row] : [];
    }),
  );
  const parkedBottomIds = createMemo(() =>
    resolved().server.filter((id) => bottomItemsById().get(id)?.renderParked !== undefined),
  );

  const announce = (text: string) => {
    setAnnouncement("");
    queueMicrotask(() => setAnnouncement(text));
  };
  const labelOf = (id: string) => rows().get(id)?.label ?? id;

  function commit(id: string, place: RailPlace, index?: number): void {
    setLayout(moveRailItem(layout(), resolved(), id, { place, index }));
    if (place !== "server") {
      if (isPinnablePage(id) && !props.pinned.includes(id)) props.onPinChange(id, true);
      bottomItemsById().get(id)?.onRestoreToRail?.();
    }
    announce(t(place === "server" ? "app.rail.movedToServerMenu" : "app.rail.movedToRail", { name: labelOf(id) }));
  }

  const drag = createRailDrag({
    nav: () => nav,
    resolved,
    host,
    overflow,
    opensOnPress: (id) => bottomItemsById().get(id)?.opensOnPress === true,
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
        bottomItemsById().get(id)?.onRestoreToRail?.();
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
          {(shownPage) =>
            frame(
              id,
              shownPage().label,
              () => (
                <RailButton
                  label={shownPage().notice ?? shownPage().label}
                  suppressTooltip={moreOpen()}
                  notice={Boolean(shownPage().notice)}
                  current={props.current === id}
                  onClick={(button) => shownPage().open(button)}
                  onPreload={shownPage().preload}
                >
                  {renderRailPageIcon(shownPage())}
                </RailButton>
              ),
              shownPage().menu,
            )
          }
        </Show>
      );
    }
    const item = () => bottomItemsById().get(id);
    const renderer = createMemo(() => item()?.render);
    return (
      <Show when={renderer()}>
        {(renderFn) => (
          <RailItemFrame
            id={id}
            label={item()?.label ?? id}
            menu={itemMenu(id, item()?.menu)}
            offset={drag.offset(id)}
            dragging={drag.draggingId() === id && drag.draggingKind() === "rail"}
            onPointerDown={(event, element) => drag.pointerDown(event, id, "rail", element)}
          >
            {renderFn()()}
          </RailItemFrame>
        )}
      </Show>
    );
  };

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
          <div
            class="window-rail-group"
            data-motion-group=""
            ref={(element) => {
              pageGroup = element;
            }}
          >
            <RailItemFrame
              id="agents"
              label={t("app.rail.agents")}
              menu={[{ label: t("app.rail.resetRail"), icon: RotateCcw, open: resetRail }]}
              offset={0}
              dragging={false}
              onPointerDown={() => undefined}
            >
              <RailButton
                label={t("app.rail.agents")}
                suppressTooltip={moreOpen()}
                current={props.current === "agents"}
                onClick={props.onAgents}
              >
                <RailIcon name="agents" />
              </RailButton>
            </RailItemFrame>
            <For each={shownTopItems()}>{(id) => railItem(id)}</For>
            <div class="window-rail-item" data-rail-fixed="more" style={{ "--rail-drag-y": `${drag.moreOffset()}px` }}>
              <RailMoreMenu
                pages={pages()}
                current={props.current}
                open={moreOpen()}
                onOpenChange={setMoreOpen}
                pinned={[...pinnedTop(), ...pinnedBottom()]}
                shown={[...shownTop(), ...pinnedBottom()]}
                onPinChange={pinChange}
              />
            </div>
          </div>
          <div
            class="window-rail-end"
            ref={(element) => {
              railEnd = element;
            }}
          >
            <div
              class="window-rail-group"
              data-motion-group=""
              ref={(element) => {
                endGroup = element;
              }}
            >
              <For each={resolved().bottom}>{(id) => railItem(id)}</For>
            </div>
            <div class="window-rail-server-slot">{props.server}</div>
          </div>
          <For each={parkedBottomIds()}>
            {(id) => {
              const renderParked = createMemo(() => bottomItemsById().get(id)?.renderParked);
              return <Show when={renderParked()}>{(fn) => <div hidden>{fn()()}</div>}</Show>;
            }}
          </For>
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
