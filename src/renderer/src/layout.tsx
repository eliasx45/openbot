import type { AppInfo } from "@openbot/contracts/ipc";
import type { ServerView } from "@openbot/ui/features/servers/ServerMenu";
import { SIDEBAR_CHAT_ORDERS, type SidebarChatOrder } from "@openbot/ui/features/sidebar/sidebar-types";
import {
  PAGE_RAIL_HIDDEN_BY_DEFAULT,
  PAGE_RAIL_HIDEABLE_ITEMS,
  PAGE_RAIL_PINNABLE_PAGES,
  type PageRailHideableItem,
  type PageRailPinnablePage,
} from "@openbot/ui/features/window/PageRail";
import { EMPTY_RAIL_LAYOUT, parseRailLayout, type RailLayout } from "@openbot/ui/features/window/rail-layout";
import { createEffect, createMemo, createSignal, onSettled, untrack } from "solid-js";
import { z } from "zod";
import { readPanelWidth } from "./components/panel-width-storage";
import { createNarrowWindow, type NarrowPane } from "./features/window/narrow-window";
import {
  CONVERSATION_MIN_WIDTH,
  LEFT_PANEL_CLOSED_STORAGE_KEY,
  LEFT_PANEL_COLLAPSED_STORAGE_KEY,
  LEFT_PANEL_DEFAULT,
  LEFT_PANEL_MAX,
  LEFT_PANEL_MIN,
  LEFT_PANEL_STORAGE_KEY,
  MAC_SERVER_RAIL_WIDTH,
  NARROW_SERVER_RAIL_WIDTH,
  RAIL_HIDDEN_STORAGE_KEY,
  RAIL_LAYOUT_STORAGE_KEY,
  RAIL_PINS_STORAGE_KEY,
  SERVER_RAIL_WIDTH,
  SERVER_VIEW_STORAGE_KEY,
  SIDEBAR_CHAT_ORDER_STORAGE_KEY,
  USAGE_PACE_STORAGE_KEY,
} from "./layout-constants";
import { usePlatform } from "./platform";
import { createSimpleContext } from "./simple-context";

function shouldAutoCompactSidebar(
  platform: AppInfo["platform"] | undefined,
  panelWidth: number,
  serverView: ServerView,
): boolean {
  const serverRailWidth =
    platform === undefined || serverView === "menu"
      ? 0
      : platform === "darwin"
        ? MAC_SERVER_RAIL_WIDTH
        : window.innerWidth <= 800
          ? NARROW_SERVER_RAIL_WIDTH
          : SERVER_RAIL_WIDTH;
  return window.innerWidth - serverRailWidth - panelWidth < CONVERSATION_MIN_WIDTH;
}

const RAIL_PINNED_BY_DEFAULT: ReadonlySet<PageRailPinnablePage> = new Set([
  "dashboard",
  "tasks",
  "workflows",
  "usage",
  "library",
  "game-studio",
  "crm",
  "email",
  "apps", // Fork (docs/fork/FEATURES.md #123)
]);

const railPinChoicesSchema = z.record(z.string(), z.boolean().optional().catch(undefined));

type RailPinChoices = z.infer<typeof railPinChoicesSchema>;

function readRailChoices(key: string): RailPinChoices {
  try {
    const parsed = railPinChoicesSchema.safeParse(JSON.parse(window.localStorage.getItem(key) ?? "{}"));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function readRailPinChoices(): RailPinChoices {
  return readRailChoices(RAIL_PINS_STORAGE_KEY);
}

function readRailHiddenChoices(): RailPinChoices {
  return readRailChoices(RAIL_HIDDEN_STORAGE_KEY);
}

/** Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"). */
function readRailLayout(): RailLayout {
  try {
    const saved = window.localStorage.getItem(RAIL_LAYOUT_STORAGE_KEY);
    return saved ? parseRailLayout(JSON.parse(saved)) : EMPTY_RAIL_LAYOUT;
  } catch {
    return EMPTY_RAIL_LAYOUT;
  }
}

function readUsagePaceChoices(): RailPinChoices {
  return readRailChoices(USAGE_PACE_STORAGE_KEY);
}

function readSidebarChatOrder(): SidebarChatOrder {
  try {
    const saved = window.localStorage.getItem(SIDEBAR_CHAT_ORDER_STORAGE_KEY);
    return SIDEBAR_CHAT_ORDERS.find((order) => order === saved) ?? "unread-group";
  } catch {
    return "unread-group";
  }
}

const Layout = createSimpleContext({
  name: "Layout",
  init: () => {
    const platform = usePlatform();
    const [leftPanelWidth, setLeftPanelWidth] = createSignal(
      readPanelWidth(LEFT_PANEL_STORAGE_KEY, LEFT_PANEL_DEFAULT, LEFT_PANEL_MIN, LEFT_PANEL_MAX),
    );
    const [leftPanelCollapsed, setLeftPanelCollapsed] = createSignal(
      window.localStorage.getItem(LEFT_PANEL_COLLAPSED_STORAGE_KEY) === "true",
    );
    const [serverView, setServerViewSignal] = createSignal<ServerView>(
      window.localStorage.getItem(SERVER_VIEW_STORAGE_KEY) === "rail" ? "rail" : "menu",
    );
    const [sidebarChatOrder, setSidebarChatOrderSignal] = createSignal<SidebarChatOrder>(readSidebarChatOrder());
    const [railPinChoices, setRailPinChoices] = createSignal<RailPinChoices>(readRailPinChoices());
    const [railLayout, setRailLayoutSignal] = createSignal<RailLayout>(readRailLayout());
    const railPinned = createMemo(() => {
      const choices = railPinChoices();
      return PAGE_RAIL_PINNABLE_PAGES.filter((page) => choices[page] ?? RAIL_PINNED_BY_DEFAULT.has(page));
    });
    const [railHiddenChoices, setRailHiddenChoices] = createSignal<RailPinChoices>(readRailHiddenChoices());
    const railHidden = createMemo(() => {
      const choices = railHiddenChoices();
      return PAGE_RAIL_HIDEABLE_ITEMS.filter((item) => choices[item] ?? PAGE_RAIL_HIDDEN_BY_DEFAULT.has(item));
    });
    const [usagePaceChoices, setUsagePaceChoices] = createSignal<RailPinChoices>(readUsagePaceChoices());
    const usagePaceShown = createMemo(() =>
      Object.entries(usagePaceChoices()).flatMap(([key, shown]) => (shown === true ? [key] : [])),
    );
    const [leftPanelAutoCompact, setLeftPanelAutoCompact] = createSignal(false);
    const [sidebarClosed, setSidebarClosedSignal] = createSignal(
      window.localStorage.getItem(LEFT_PANEL_CLOSED_STORAGE_KEY) === "true",
    );
    const leftPanelNarrow = createMemo(() => leftPanelCollapsed() || leftPanelAutoCompact());
    const narrowWindow = createNarrowWindow();
    const [narrowPane, setNarrowPane] = createSignal<NarrowPane>("conversation");
    // Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides keep the chat still"): a sidebar that
    // slides closed keeps its full look (rows, folders, top bar) until it is out of sight, then turns compact.
    const [sidebarSliding, setSidebarSliding] = createSignal(false);
    const leftPanelCompact = createMemo(
      () => !narrowWindow() && ((sidebarClosed() && !sidebarSliding()) || leftPanelNarrow()),
    );
    /** Runs before the sidebar opens or closes (the layout is still the old one); true when it will slide. */
    let beforeSidebarToggle: ((closed: boolean) => boolean) | undefined;
    const serverRailVisible = createMemo(
      () => platform.appInfo() !== null && !platform.secondaryWindow && serverView() === "rail",
    );

    function updateResponsiveSidebar(): void {
      setLeftPanelAutoCompact(shouldAutoCompactSidebar(platform.appInfo()?.platform, leftPanelWidth(), serverView()));
    }

    createEffect(
      () => ({ osPlatform: platform.appInfo()?.platform, panelWidth: leftPanelWidth(), view: serverView() }),
      ({ osPlatform, panelWidth, view }) => {
        setLeftPanelAutoCompact(shouldAutoCompactSidebar(osPlatform, panelWidth, view));
      },
    );

    onSettled(() => {
      window.addEventListener("resize", updateResponsiveSidebar);
      return () => window.removeEventListener("resize", updateResponsiveSidebar);
    });

    function readRailPinsFromStorage(event: StorageEvent): void {
      if (event.key === null || event.key === RAIL_PINS_STORAGE_KEY) setRailPinChoices(readRailPinChoices());
      if (event.key === null || event.key === RAIL_HIDDEN_STORAGE_KEY) setRailHiddenChoices(readRailHiddenChoices());
      if (event.key === null || event.key === RAIL_LAYOUT_STORAGE_KEY) setRailLayoutSignal(readRailLayout());
      if (event.key === null || event.key === USAGE_PACE_STORAGE_KEY) setUsagePaceChoices(readUsagePaceChoices());
      if (event.key === null || event.key === SIDEBAR_CHAT_ORDER_STORAGE_KEY)
        setSidebarChatOrderSignal(readSidebarChatOrder());
    }

    onSettled(() => {
      window.addEventListener("storage", readRailPinsFromStorage);
      return () => window.removeEventListener("storage", readRailPinsFromStorage);
    });

    function setSidebarCollapsed(collapsed: boolean): void {
      setLeftPanelCollapsed(collapsed);
      window.localStorage.setItem(LEFT_PANEL_COLLAPSED_STORAGE_KEY, String(collapsed));
    }

    function setSidebarClosed(closed: boolean): void {
      if (closed !== untrack(sidebarClosed)) setSidebarSliding(beforeSidebarToggle?.(closed) ?? false);
      setSidebarClosedSignal(closed);
      window.localStorage.setItem(LEFT_PANEL_CLOSED_STORAGE_KEY, String(closed));
    }

    function setServerView(view: ServerView): void {
      setServerViewSignal(view);
      window.localStorage.setItem(SERVER_VIEW_STORAGE_KEY, view);
    }

    function setSidebarChatOrder(order: SidebarChatOrder): void {
      setSidebarChatOrderSignal(order);
      try {
        window.localStorage.setItem(SIDEBAR_CHAT_ORDER_STORAGE_KEY, order);
      } catch {}
    }

    function saveRailPins(choices: RailPinChoices): void {
      setRailPinChoices(choices);
      try {
        window.localStorage.setItem(RAIL_PINS_STORAGE_KEY, JSON.stringify(choices));
      } catch {}
    }

    function setRailPinned(page: PageRailPinnablePage, pinned: boolean): void {
      saveRailPins({ ...railPinChoices(), ...readRailPinChoices(), [page]: pinned });
    }

    function setFirstRunPins(picked: Partial<Record<PageRailPinnablePage, boolean>>): void {
      const choices: RailPinChoices = {
        tasks: false,
        library: false,
        email: false,
        ...railPinChoices(),
        ...readRailPinChoices(),
      };
      for (const page of PAGE_RAIL_PINNABLE_PAGES) {
        const pinned = picked[page];
        if (pinned !== undefined) choices[page] = pinned;
      }
      saveRailPins(choices);
    }

    function setRailHidden(item: PageRailHideableItem, hidden: boolean): void {
      const choices = { ...railHiddenChoices(), ...readRailHiddenChoices(), [item]: hidden };
      setRailHiddenChoices(choices);
      try {
        window.localStorage.setItem(RAIL_HIDDEN_STORAGE_KEY, JSON.stringify(choices));
      } catch {}
    }

    function setRailLayout(next: RailLayout): void {
      setRailLayoutSignal(next);
      try {
        window.localStorage.setItem(RAIL_LAYOUT_STORAGE_KEY, JSON.stringify(next));
      } catch {}
    }

    /** "Reset rail": the default places and the default pins. */
    function resetRail(): void {
      setRailLayoutSignal(EMPTY_RAIL_LAYOUT);
      setRailPinChoices({});
      setRailHiddenChoices({});
      try {
        window.localStorage.removeItem(RAIL_LAYOUT_STORAGE_KEY);
        window.localStorage.removeItem(RAIL_PINS_STORAGE_KEY);
        window.localStorage.removeItem(RAIL_HIDDEN_STORAGE_KEY);
      } catch {}
    }

    function setUsagePaceShown(key: string, shown: boolean): void {
      const choices: RailPinChoices = { ...usagePaceChoices(), ...readUsagePaceChoices() };
      if (shown) choices[key] = true;
      else delete choices[key];
      setUsagePaceChoices(choices);
      try {
        window.localStorage.setItem(USAGE_PACE_STORAGE_KEY, JSON.stringify(choices));
      } catch {}
    }

    function expandSidebar(): void {
      setSidebarClosed(false);
      setSidebarCollapsed(false);
      setLeftPanelAutoCompact(false);
    }

    return {
      leftPanelWidth,
      setLeftPanelWidth,
      leftPanelCompact,
      leftPanelNarrow,
      narrowWindow,
      narrowPane,
      setNarrowPane,
      setSidebarCollapsed,
      sidebarClosed,
      setSidebarClosed,
      expandSidebar,
      /** The frame's slide: measures the old layout before a toggle, and says when the slide has ended. */
      onBeforeSidebarToggle(listener: (closed: boolean) => boolean): () => void {
        beforeSidebarToggle = listener;
        return () => {
          if (beforeSidebarToggle === listener) beforeSidebarToggle = undefined;
        };
      },
      endSidebarSlide: () => setSidebarSliding(false),
      serverView,
      setServerView,
      serverRailVisible,
      sidebarChatOrder,
      setSidebarChatOrder,
      railPinned,
      setRailPinned,
      setFirstRunPins,
      railHidden,
      setRailHidden,
      railLayout,
      setRailLayout,
      resetRail,
      usagePaceShown,
      setUsagePaceShown,
    };
  },
});

export const LayoutProvider = Layout.provider;
export const useLayout = Layout.use;
