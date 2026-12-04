import { Archive, ContextMenu, Trash2 } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { type ThreadItem, threadBusy } from "./thread-types";

/**
 * The Archive and Delete items of a side thread's menu: the tab's context menu, and (fork #195) the strip chip's
 * and the thread list row's. A thread that works or waits keeps both off; a queued one can't be deleted.
 */
export function ThreadArchiveItems(props: {
  thread: ThreadItem;
  onArchive?: ((id: string) => void) | undefined;
  onDelete?: ((id: string) => void) | undefined;
}) {
  const { t } = useText();
  const busy = () => threadBusy(props.thread.status);
  return (
    <>
      <Show when={props.onArchive}>
        {(archive) => (
          <ContextMenu.Item disabled={busy()} onSelect={() => archive()(props.thread.id)}>
            <Archive class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("conversation.threads.archive")}</span>
          </ContextMenu.Item>
        )}
      </Show>
      <Show when={props.onDelete}>
        {(remove) => (
          <ContextMenu.Item
            class="ui-action-menu-danger"
            disabled={busy() || props.thread.status.kind === "queued"}
            onSelect={() => remove()(props.thread.id)}
          >
            <Trash2 class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("common.delete")}</span>
          </ContextMenu.Item>
        )}
      </Show>
    </>
  );
}
