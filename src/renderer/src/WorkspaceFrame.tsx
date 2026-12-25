import type { ServerSummary } from "@openbot/contracts/ipc";
import { RemoteCompatibilityScreen } from "@openbot/ui/features/remote-desktop/RemoteCompatibilityScreen";
import { type ServerPaywall, ServerPaywallScreen } from "@openbot/ui/features/servers/ServerPaywall";
import { ServerPlanEndedScreen, serverPlanScreenShown } from "@openbot/ui/features/servers/ServerPlanEnd";
import { MOTION } from "@openbot/ui/motion-tokens";
import { createPresence } from "@openbot/ui/presence";
import { prefersReducedMotion } from "@openbot/ui/utils";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  omit,
  onCleanup,
  onSettled,
  type ParentProps,
  Show,
  untrack,
} from "solid-js";
import type { NarrowPane } from "./features/window/narrow-window";
import { type WindowPage, windowPageKind } from "./features/window/window-page-context";
import { useLayout } from "./layout";
import { LEFT_PANEL_COMPACT } from "./layout-constants";
import { usePlatform } from "./platform";
import { prepareSidebarSlide, slideSidebar } from "./sidebar-slide";
import { WorkspaceLeftPanelResizer } from "./WorkspaceLeftPanelResizer";

type TopRowControls = { history: boolean; toggle: boolean; update: boolean };

const flag = (shown: boolean) => (shown ? "" : undefined);

type WorkspaceFrameProps = ParentProps<
  {
    compact: boolean;
    narrowPane?: NarrowPane | undefined;
    narrowEdge?: boolean;
    hidden?: boolean;
    blockedServer: ServerSummary | null;
    paywall?: ServerPaywall;
    onRetryServer: (serverId: string) => Promise<void>;
    planDeletesAt: (serverId: string) => number | null;
    onRenewPlan?: ((serverId: string) => Promise<void>) | undefined;
    left: JSX.Element;
    windowPage: WindowPage;
    topRowControls: TopRowControls;
    page?: JSX.Element;
    connection?: JSX.Element;
    initialLoading?: boolean;
    pageLoading?: boolean;
    loadingCover?: boolean;
    empty?: JSX.Element;
    after?: JSX.Element;
  } & Omit<JSX.HTMLAttributes<HTMLDivElement>, "children">
>;

export function WorkspaceFrame(props: WorkspaceFrameProps) {
  const platform = usePlatform();
  const layout = useLayout();
  const pageOpen = () => windowPageKind(props.windowPage) !== "agents";
  // Fork (perf-pages): a page slides and fades in over the chat and out of it (crossfade). While it closes it stays
  // mounted with the frame's page attributes (its own layout), and the chat and sidebar list under it are drawn
  // again at once in their usual look (`data-window-page-motion`), fading in; while it opens they fade out under it.
  const page = createPresence(pageOpen);
  const shownPage = createMemo<WindowPage>((previous) =>
    pageOpen() || !page.present() || previous === undefined ? props.windowPage : previous,
  );
  const [motion, setMotion] = createSignal<"enter" | "leave" | null>(null);
  let motionTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(motionTimer));
  createEffect(pageOpen, (open, wasOpen) => {
    clearTimeout(motionTimer);
    if (wasOpen === undefined || open === wasOpen || prefersReducedMotion()) {
      setMotion(null);
      return;
    }
    setMotion(open ? "enter" : "leave");
    // The old content is hidden (open) or the page gone (close) once the motion has played.
    motionTimer = setTimeout(() => setMotion(null), open ? MOTION.inMs : MOTION.outMs + 50);
  });
  const rest = omit(
    props,
    "compact",
    "narrowPane",
    "narrowEdge",
    "hidden",
    "blockedServer",
    "paywall",
    "onRetryServer",
    "planDeletesAt",
    "onRenewPlan",
    "left",
    "windowPage",
    "topRowControls",
    "page",
    "after",
    "children",
    "connection",
    "initialLoading",
    "pageLoading",
    "loadingCover",
    "empty",
    "class",
  );

  const compactWidth = () => props.compact && (!pageOpen() || layout.leftPanelNarrow());
  const planScreenShown = () => serverPlanScreenShown(props.blockedServer, props.planDeletesAt);
  const paywallView = () => {
    const paywall = props.paywall;
    const server = paywall?.server();
    return paywall && server ? { paywall, server } : null;
  };
  const fullScreen = () => planScreenShown() || paywallView() !== null;
  const leftPanelWidth = () => {
    if (fullScreen()) return 0;
    return compactWidth() ? LEFT_PANEL_COMPACT : layout.leftPanelWidth();
  };

  // Fork (docs/fork/FEATURES.md, "Side panel and shell motion"): the sidebar's columns change once and
  // the chat slides with `transform`. The open width is kept for the next close.
  let frame: HTMLDivElement | undefined;
  // The sidebar is the `left` slot's: its state is set on it here (see usage.css).
  createEffect(motion, (state) => {
    const sidebar = frame?.querySelector(":scope > .sidebar");
    if (state) sidebar?.setAttribute("data-under-page", state);
    else sidebar?.removeAttribute("data-under-page");
  });
  let openWidth = 0;
  onSettled(() => {
    const sidebar = frame?.querySelector(":scope > .sidebar");
    if (!sidebar) return;
    const sizes = new ResizeObserver(([entry]) => {
      if (entry && !untrack(layout.sidebarClosed)) openWidth = entry.borderBoxSize[0]?.inlineSize ?? openWidth;
    });
    sizes.observe(sidebar);
    return () => sizes.disconnect();
  });
  // Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides keep the chat still"): the old layout is
  // measured before the toggle, while it is still laid out; the slide plays once the columns changed.
  onSettled(() =>
    layout.onBeforeSidebarToggle((closing) => {
      if (!frame) return false;
      // A sidebar closed since start-up was never measured open: its column's width then.
      const width =
        openWidth || untrack(() => (layout.leftPanelNarrow() ? LEFT_PANEL_COMPACT : layout.leftPanelWidth()));
      return prepareSidebarSlide(frame, closing, width);
    }),
  );
  createEffect(layout.sidebarClosed, (closed, previous) => {
    if (previous === undefined || closed === previous || !frame) return;
    return slideSidebar(frame, closed, layout.endSidebarSlide);
  });

  const blockedContent = () => (
    <Show when={props.blockedServer} keyed fallback={props.children}>
      {(server) => (
        <Show
          when={planScreenShown()}
          fallback={<RemoteCompatibilityScreen server={server} onRetry={() => props.onRetryServer(server.id)} />}
        >
          <ServerPlanEndedScreen
            server={server}
            deleteAt={props.planDeletesAt(server.id)}
            onRenew={props.onRenewPlan}
            onRetry={() => void props.onRetryServer(server.id)}
          />
        </Show>
      )}
    </Show>
  );

  return (
    <div
      {...rest}
      ref={(element) => {
        frame = element;
        platform.setAppFrameElement(element);
      }}
      data-window-page={shownPage()}
      data-window-page-kind={windowPageKind(shownPage())}
      data-window-page-motion={motion() ?? undefined}
      data-narrow-pane={props.narrowPane}
      data-top-row-history={flag(props.topRowControls.history)}
      data-top-row-toggle={flag(props.topRowControls.toggle)}
      data-top-row-update={flag(props.topRowControls.update)}
      class={[
        "app-frame",
        props.class,
        {
          "app-frame-sidebar-compact": props.compact,
          "app-frame-sidebar-closed": layout.sidebarClosed() && !layout.narrowWindow(),
          "app-frame-edge": platform.appInfo() !== null,
          "app-frame-edge-layout": platform.appInfo() !== null && (props.narrowEdge === true || !layout.narrowWindow()),
          "app-frame-with-server-rail": layout.serverRailVisible(),
          "app-frame-page-open": windowPageKind(shownPage()) !== "agents",
          "app-frame-platform-darwin": platform.appInfo()?.platform === "darwin",
        },
      ]}
      aria-hidden={props.hidden ? "true" : undefined}
      style={`--left-panel-width: ${leftPanelWidth()}px`}
    >
      <Show when={!props.empty} fallback={props.empty}>
        {props.left}
        <Show when={!fullScreen()}>
          <WorkspaceLeftPanelResizer />
        </Show>
        <div
          class="app-frame-panes server-connection-workspace"
          data-under-page={motion() ?? undefined}
          data-page-loading={flag(props.pageLoading === true)}
          data-loading-cover={flag(props.loadingCover === true)}
          aria-hidden={pageOpen() ? "true" : undefined}
        >
          {props.connection}
          <div class="server-connection-content" hidden={props.initialLoading && !props.blockedServer}>
            <Show when={paywallView()} fallback={blockedContent()}>
              {(view) => <ServerPaywallScreen server={view().server} paywall={view().paywall} />}
            </Show>
          </div>
        </div>
        <Show when={page.present()}>
          <div class="conversation-panel window-page" ref={page.ref}>
            {props.page}
          </div>
        </Show>
      </Show>
      {props.after}
    </div>
  );
}
