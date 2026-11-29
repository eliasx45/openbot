import { createPresence } from "@openbot/ui/presence";
import type { JSX } from "@solidjs/web";
import { type Accessor, Show } from "solid-js";

/**
 * One card of the stack above the composer (a notice, the replies a chat waits for, quote notes…).
 * Fork (perf F9 intent, composer spacing): it fades in and rises a few pixels, and fades and sinks out
 * before it unmounts (Presence); its height changes once, so the chat above does not reflow every frame.
 * `data-open` says whether it is shown or leaving, for the stack's own styles.
 */
export function ComposerStackCard<T>(props: {
  when: T | false | null | undefined;
  children: (value: Accessor<NonNullable<T>>) => JSX.Element;
}) {
  const presence = createPresence(() => props.when);
  const open = () => presence.phase() === "open";
  return (
    <Show when={presence.present() ? presence.value() : undefined}>
      {(value) => (
        <div
          ref={presence.ref}
          class="composer-stack-card"
          data-open={open() ? "true" : "false"}
          aria-hidden={open() ? undefined : "true"}
          inert={open() ? undefined : true}
        >
          <div class="composer-stack-card-inner">{props.children(value)}</div>
        </div>
      )}
    </Show>
  );
}
