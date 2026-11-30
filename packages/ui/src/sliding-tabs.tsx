import { useTabsContext } from "@kobalte/core/tabs";
import type { ComponentProps, JSX } from "@solidjs/web";
import { createEffect, omit, onCleanup } from "solid-js";
import { Tabs } from "./complex";
import { cx } from "./utils";

export type SlidingTabsRootProps = ComponentProps<typeof Tabs.Root>;
export type SlidingTabsListProps = ComponentProps<typeof Tabs.List>;
export type SlidingTabsTriggerProps = ComponentProps<typeof Tabs.Trigger>;
export type SlidingTabsContentProps = ComponentProps<typeof Tabs.Content>;
export type SlidingTabsContentSlotProps = JSX.HTMLAttributes<HTMLDivElement>;

function SlidingTabsRoot(props: SlidingTabsRootProps) {
  const others = omit(props, "activationMode", "orientation");
  return <Tabs.Root {...others} activationMode={props.activationMode ?? "automatic"} orientation="horizontal" />;
}

function SlidingTabsList(props: SlidingTabsListProps) {
  const others = omit(props, "class", "children");
  let indicator: HTMLDivElement | undefined;
  let readyFrame: number | undefined;
  let disposed = false;

  queueMicrotask(() => {
    if (disposed) return;
    readyFrame = window.requestAnimationFrame(() => {
      if (!indicator) return;
      void indicator.offsetWidth;
      indicator.removeAttribute("data-initializing");
    });
  });

  onCleanup(() => {
    disposed = true;
    if (readyFrame !== undefined) window.cancelAnimationFrame(readyFrame);
  });

  return (
    <Tabs.List {...others} class={cx("ui-sliding-tabs", props.class)}>
      <Tabs.Indicator ref={indicator} class="ui-sliding-tabs-pill" data-initializing="" />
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
