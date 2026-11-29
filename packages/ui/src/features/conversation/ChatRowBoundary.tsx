import type { JSX } from "@solidjs/web";
import { Errored } from "solid-js";
import { Button } from "../../button";
import { reportRenderFailure } from "../../render-failures";
import { useText } from "../../text";

export function ChatRowBoundary(props: { children: JSX.Element }) {
  const { t } = useText();
  return (
    <Errored
      fallback={(error, reset) => {
        reportRenderFailure("chat-row", error());
        return (
          <p class="chat-row-unavailable">
            <span>{t("chat.row.unavailable")}</span>
            <Button type="button" variant="ghost" size="xs" onClick={reset}>
              {t("common.retry")}
            </Button>
          </p>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}
