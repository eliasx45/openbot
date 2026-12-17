import { ProviderLogo } from "@openbot/brand";
import { isAgentProvider } from "@openbot/contracts/ipc";
import { Cpu } from "@openbot/ui";
import { createMemo, Show } from "solid-js";
import { formatTaskModelBadge } from "../composer-model-options";

export interface ThreadModelBadgeProps {
  provider?: string | undefined;
  model?: string | undefined;
  compact?: boolean | undefined;
  class?: string | undefined;
}

export function ThreadModelBadge(props: ThreadModelBadgeProps) {
  const info = createMemo(() => formatTaskModelBadge(props.provider, props.model));
  const logoProvider = () => {
    const provider = info()?.provider;
    return provider && isAgentProvider(provider) ? provider : undefined;
  };
  return (
    <Show when={info()}>
      {(badge) => (
        <span
          class={["thread-model-badge", props.class]}
          data-compact={props.compact ? "" : undefined}
          title={badge().tooltip}
        >
          <span class="thread-model-badge-icon" aria-hidden="true">
            <Show when={logoProvider()} fallback={<Cpu class="thread-model-badge-glyph" />}>
              {(provider) => <ProviderLogo provider={provider()} class="thread-model-badge-logo" />}
            </Show>
          </span>
          <span class="thread-model-badge-label">{props.compact ? badge().compactLabel : badge().label}</span>
        </span>
      )}
    </Show>
  );
}
