import type { JSX } from "@solidjs/web";
import { Errored, Show } from "solid-js";
import { Button } from "../../button";
import { reportRenderFailure } from "../../render-failures";
import { useText } from "../../text";

const RAW_SHOWN_CHARACTERS = 4_000;

export function MessageBlockBoundary(props: { children: JSX.Element; raw?: string | undefined }) {
  const { t } = useText();
  return (
    <Errored
      fallback={(error, reset) => {
        reportRenderFailure("message-block", error());
        return (
          <div class="message-block-unavailable" role="note">
            <div class="message-block-unavailable-notice">
              <span>{t("chat.block.unavailable")}</span>
              <Button type="button" variant="ghost" size="xs" onClick={reset}>
                {t("common.retry")}
              </Button>
            </div>
            <Show when={props.raw?.trim()}>
              {(raw) => (
                <pre class="message-block-unavailable-raw" dir="ltr">
                  {raw().slice(0, RAW_SHOWN_CHARACTERS)}
                </pre>
              )}
            </Show>
          </div>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}
