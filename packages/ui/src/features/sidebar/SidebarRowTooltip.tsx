import { Tooltip } from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { children, createSignal, Show } from "solid-js";

type SidebarRowTooltipProps = {
  enabled?: boolean | undefined;
  openDelay: number;
  menuOpen?: boolean | undefined;
  class: string;
  content: JSX.Element;
  children: JSX.Element;
};

/**
 * Fork (docs/fork/FEATURES.md, "Sidebar and side panel slides keep the chat still"): the
 * row is built once and moved into or out of the tooltip's trigger when the tooltip turns on or off
 * (the sidebar closing or opening), instead of every row being built again in the click's frame.
 */
export function SidebarRowTooltip(props: SidebarRowTooltipProps) {
  const row = children(() => props.children);
  return (
    <Show when={props.enabled !== false} fallback={row()}>
      <SidebarRowTooltipRoot {...props}>{row()}</SidebarRowTooltipRoot>
    </Show>
  );
}

function SidebarRowTooltipRoot(props: SidebarRowTooltipProps) {
  const [open, setOpen] = createSignal(false);
  const [pressed, setPressed] = createSignal(false);
  const leaveRow = () => {
    setPressed(false);
    setOpen(false);
  };
  return (
    <Tooltip.Root
      open={open() && !pressed() && props.menuOpen !== true}
      onOpenChange={setOpen}
      placement="right"
      gutter={10}
      openDelay={props.openDelay}
      closeDelay={0}
      skipDelayDuration={300}
      ignoreSafeArea
    >
      <Tooltip.Trigger
        as="div"
        class="sidebar-agent-tooltip-trigger"
        onPointerDown={() => setPressed(true)}
        onPointerLeave={leaveRow}
      >
        {props.children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content class={props.class}>{props.content}</Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
