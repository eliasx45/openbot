import { useLocale } from "@kobalte/core/i18n";
import { useTabsContext } from "@kobalte/core/tabs";
import type { ComponentProps, JSX } from "@solidjs/web";
import { createEffect, omit, onCleanup } from "solid-js";
import { Tabs } from "./complex";
import {
  cancelFrameBatch,
  cancelFrameWrite,
  type FrameBatchJob,
  queueFrameBatch,
  queueFrameWrite,
} from "./frame-batch";
import { cx } from "./utils";

export type SlidingTabsRootProps = ComponentProps<typeof Tabs.Root>;
export type SlidingTabsListProps = ComponentProps<typeof Tabs.List>;
export type SlidingTabsTriggerProps = ComponentProps<typeof Tabs.Trigger>;
export type SlidingTabsContentProps = ComponentProps<typeof Tabs.Content>;
export type SlidingTabsContentSlotProps = JSX.HTMLAttributes<HTMLDivElement>;

interface TabResizeHandle {
  onResize: () => void;
}

const tabResizeHandles = new WeakMap<Element, TabResizeHandle>();
let sharedTabResizeObserver: ResizeObserver | undefined;

function handleTabResizes(entries: ResizeObserverEntry[]): void {
  for (const entry of entries) {
    tabResizeHandles.get(entry.target)?.onResize();
  }
}

function observeTabResize(element: Element, handle: TabResizeHandle): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  sharedTabResizeObserver ??= new ResizeObserver(handleTabResizes);
  tabResizeHandles.set(element, handle);
  sharedTabResizeObserver.observe(element);
  return () => {
    if (tabResizeHandles.get(element) === handle) tabResizeHandles.delete(element);
    sharedTabResizeObserver?.unobserve(element);
  };
}

function SlidingTabsRoot(props: SlidingTabsRootProps) {
  const others = omit(props, "activationMode", "orientation");
  return <Tabs.Root {...others} activationMode={props.activationMode ?? "automatic"} orientation="horizontal" />;
}

/**
 * Fork (sw2x layout-tabs): replaces Kobalte's `Tabs.Indicator` and the old `void indicator.offsetWidth`
 * reflow. All mounted tab lists share one 2-phase frame batch (read all selected tabs first, then write
 * pill styles together) and one shared ResizeObserver. `data-initializing` / `data-resizing` stay set
 * for the paint of the snapped frame and are cleared on the following frame with zero forced reflow.
 */
function SlidingTabsIndicator() {
  const context = useTabsContext();
  const { direction } = useLocale();
  let indicator: HTMLDivElement | undefined;
  let activeTab: HTMLElement | undefined;
  let activeOrientation: "horizontal" | "vertical" = "horizontal";
  let activeDirection: "ltr" | "rtl" = "ltr";
  let initializing = true;
  let resizing = false;
  let seenInitialResize = false;
  let lastTransform: string | undefined;
  let lastSizeProp: "width" | "height" | undefined;
  let lastSize: number | undefined;

  const clearInitializing = () => {
    indicator?.removeAttribute("data-initializing");
  };

  const clearResizing = () => {
    indicator?.removeAttribute("data-resizing");
  };

  const job: FrameBatchJob = {
    read() {
      const tab = activeTab;
      const pill = indicator;
      if (!tab || !pill || !tab.isConnected || !pill.isConnected) return undefined;
      const vertical = activeOrientation === "vertical";
      const offset = vertical
        ? tab.offsetTop
        : activeDirection === "rtl"
          ? -1 *
            ((tab.offsetParent instanceof HTMLElement ? tab.offsetParent.offsetWidth : 0) -
              tab.offsetWidth -
              tab.offsetLeft)
          : tab.offsetLeft;
      const size = vertical ? tab.offsetHeight : tab.offsetWidth;
      const sizeProp: "width" | "height" = vertical ? "height" : "width";
      const transform = vertical ? `translateY(${offset}px)` : `translateX(${offset}px)`;
      const wasInitializing = initializing;
      const wasResizing = resizing;
      resizing = false;

      if (
        !wasInitializing &&
        !wasResizing &&
        transform === lastTransform &&
        sizeProp === lastSizeProp &&
        size === lastSize
      ) {
        return undefined;
      }

      return () => {
        if (!pill.isConnected) return;
        if (wasResizing && !wasInitializing) {
          pill.setAttribute("data-resizing", "");
          queueFrameWrite(clearResizing);
        }
        if (transform !== lastTransform) {
          pill.style.transform = transform;
          lastTransform = transform;
        }
        if (sizeProp !== lastSizeProp || size !== lastSize) {
          if (sizeProp === "width") {
            pill.style.width = `${size}px`;
            if (lastSizeProp === "height") pill.style.height = "";
          } else {
            pill.style.height = `${size}px`;
            if (lastSizeProp === "width") pill.style.width = "";
          }
          lastSizeProp = sizeProp;
          lastSize = size;
        }
        if (wasInitializing) {
          initializing = false;
          queueFrameWrite(clearInitializing);
        }
      };
    },
  };

  const resizeHandle: TabResizeHandle = {
    onResize() {
      if (!seenInitialResize) {
        seenInitialResize = true;
        if (lastSize === undefined || lastSize > 0) return;
      }
      resizing = true;
      queueFrameBatch(job);
    },
  };

  createEffect(
    () => [context.selectedTab(), context.orientation(), direction()] as const,
    ([tab, orientation, dir]) => {
      activeTab = tab;
      activeOrientation = orientation;
      activeDirection = dir;
      seenInitialResize = false;
      if (!tab) return;
      queueFrameBatch(job);
      return observeTabResize(tab, resizeHandle);
    },
  );

  onCleanup(() => {
    cancelFrameBatch(job);
    cancelFrameWrite(clearInitializing);
    cancelFrameWrite(clearResizing);
  });

  return (
    <div
      ref={indicator}
      role="presentation"
      class="ui-sliding-tabs-pill"
      data-orientation={context.orientation()}
      data-initializing=""
    />
  );
}

function SlidingTabsList(props: SlidingTabsListProps) {
  const others = omit(props, "class", "children");
  return (
    <Tabs.List {...others} class={cx("ui-sliding-tabs", props.class)}>
      <SlidingTabsIndicator />
      {props.children}
    </Tabs.List>
  );
}

function SlidingTabsTrigger(props: SlidingTabsTriggerProps) {
  return <Tabs.Trigger {...props} class={cx("ui-sliding-tabs-trigger", props.class)} />;
}

function SlidingTabsContentSlot(props: SlidingTabsContentSlotProps) {
  const others = omit(props, "class", "children");
  return (
    <div {...others} class={cx("ui-sliding-tabs-content-slot", props.class)}>
      {props.children}
    </div>
  );
}

function SlidingTabsContent(props: SlidingTabsContentProps) {
  const context = useTabsContext();
  const others = omit(props, "class", "forceMount", "aria-hidden", "inert");
  const isSelected = () => context.listState().selectedKey() === props.value;

  return (
    <Tabs.Content
      {...others}
      forceMount
      class={cx("ui-sliding-tabs-content", props.class)}
      aria-hidden={isSelected() ? undefined : "true"}
      inert={isSelected() ? undefined : true}
    />
  );
}

export type SlidingTabsPanelProps = JSX.HTMLAttributes<HTMLDivElement> & { value: string };

/**
 * Fork (ux sweep): a tab panel for content that always holds a focusable element (the sidebar's agent list, a chat
 * diagram's preview and code), without Kobalte's tabindex watch. Tabs.Content observes its whole subtree and, at
 * every child, tabindex or disabled change, walks it for a tabbable element with getComputedStyle for each
 * candidate and its parents. Over the sidebar's long list that ran on row updates and over every row when the
 * collapsed sidebar hid them (46 ms of a 127 ms collapse click); in a chat it ran for each diagram card a scroll
 * drew (286 ms of a fast scroll up through the 1x seed). Same ids, ARIA and data-selected as Tabs.Content; an
 * unselected panel stays mounted, hidden from assistive tech and inert, like SlidingTabs.Content.
 */
function SlidingTabsPanel(props: SlidingTabsPanelProps) {
  const context = useTabsContext();
  const others = omit(props, "class", "value", "id");
  const id = () => (typeof props.id === "string" ? props.id : context.generateContentId(props.value));
  const isSelected = () => context.listState().selectedKey() === props.value;
  createEffect(
    () => [props.value, id()] as const,
    ([value, contentId]) => {
      context.contentIdsMap().set(value, contentId);
    },
  );
  return (
    <div
      {...others}
      id={id()}
      role="tabpanel"
      aria-labelledby={context.triggerIdsMap().get(props.value) ?? context.generateTriggerId(props.value)}
      data-orientation={context.orientation()}
      data-selected={isSelected() ? "" : undefined}
      aria-hidden={isSelected() ? undefined : "true"}
      inert={isSelected() ? undefined : true}
      class={cx("ui-sliding-tabs-content", props.class)}
    />
  );
}

export const SlidingTabs = {
  Root: SlidingTabsRoot,
  List: SlidingTabsList,
  Trigger: SlidingTabsTrigger,
  ContentSlot: SlidingTabsContentSlot,
  Content: SlidingTabsContent,
  Panel: SlidingTabsPanel,
};
