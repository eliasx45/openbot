import type { AppTextKey } from "@openbot/i18n";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { Button } from "./button";
import { useText } from "./text";

export const referenceChipClasses = {
  root: "reference-chip",
  icon: "reference-chip-icon",
  name: "reference-chip-name",
};

const CHIP_KIND_LABELS = {
  agent: "chat.reference.kind.agent",
  dashboard: "chat.reference.kind.dashboard",
  mcp: "chat.reference.kind.mcp",
  model: "provider.picker.model",
  plugin: "chat.reference.kind.plugin",
  quote: "chat.reference.kind.quote",
  skill: "chat.reference.kind.skill",
  tab: "chat.reference.kind.tab",
  thread: "chat.reference.kind.thread",
  section: "chat.reference.kind.section",
} as const satisfies Record<ReferenceChipKind, AppTextKey>;

const CHIP_OPEN_LABELS = {
  agent: "chat.reference.open.agent",
  dashboard: "chat.reference.open.dashboard",
  mcp: "chat.reference.open.mcp",
  model: "provider.picker.model",
  plugin: "chat.reference.open.plugin",
  quote: "chat.reference.open.quote",
  skill: "chat.reference.open.skill",
  tab: "chat.reference.open.tab",
  thread: "chat.reference.open.thread",
  section: "chat.reference.open.section",
} as const satisfies Record<ReferenceChipKind, string>;

export type ReferenceChipKind =
  | "agent"
  | "dashboard"
  | "mcp"
  | "model"
  | "plugin"
  | "quote"
  | "skill"
  | "tab"
  | "thread"
  | "section";

export function ReferenceChip(props: {
  name: string;
  /** Fork (docs/fork/FEATURES.md #127): what the chip shows instead of `name`, such as typeset math. */
  label?: JSX.Element;
  title?: string | undefined;
  icon: JSX.Element;
  kind: ReferenceChipKind;
  class?: string;
  style?: JSX.CSSProperties;
  onClick?: ((event: MouseEvent) => void) | undefined;
  "data-cuelume-tap"?: string;
}) {
  const { t } = useText();
  const content = () => (
    <>
      <span class={referenceChipClasses.icon} aria-hidden="true">
        {props.icon}
      </span>
      <span class={referenceChipClasses.name} dir="auto">
        {props.label ?? props.name}
      </span>
    </>
  );
  return (
    <Show
      when={props.onClick}
      fallback={
        <span
          class={[referenceChipClasses.root, props.class]}
          data-kind={props.kind}
          style={props.style}
          title={props.title ?? props.name}
        >
          <span class="sr-only">{`${t(CHIP_KIND_LABELS[props.kind])} `}</span>
          {content()}
        </span>
      }
    >
      <Button
        variant="ghost"
        class={[referenceChipClasses.root, props.class]}
        data-kind={props.kind}
        style={props.style}
        title={props.title ?? props.name}
        aria-label={t(CHIP_OPEN_LABELS[props.kind], { name: props.name })}
        data-cuelume-tap={props["data-cuelume-tap"] ?? "open"}
        onClick={(event) => props.onClick?.(event)}
      >
        {content()}
      </Button>
    </Show>
  );
}
