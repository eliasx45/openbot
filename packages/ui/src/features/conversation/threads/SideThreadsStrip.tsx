import { Button } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createMemo, For, Show } from "solid-js";
import { ThreadStatusMark, threadStatusLabel } from "./ThreadStatusMark";
import type { ThreadItem } from "./thread-types";

export interface SideThreadsStripProps {
  threads: readonly ThreadItem[];
  onOpen: (id: string) => void;
}

const VISIBLE_STATUSES = new Set<ThreadItem["status"]["kind"]>(["waiting", "working", "queued", "failed", "stopped"]);

const STATUS_PRIORITY: Record<ThreadItem["status"]["kind"], number> = {
  waiting: 0,
  failed: 1,
  working: 2,
  queued: 3,
  stopped: 4,
  awaiting: 5,
  idle: 6,
};

export function visibleSideThreads(threads: readonly ThreadItem[]): ThreadItem[] {
  return threads
    .filter((thread) => thread.kind === "side" && VISIBLE_STATUSES.has(thread.status.kind))
    .sort((left, right) => {
      const priority = STATUS_PRIORITY[left.status.kind] - STATUS_PRIORITY[right.status.kind];
      return priority !== 0 ? priority : right.updatedAt.localeCompare(left.updatedAt);
    });
}

function threadDetail(thread: ThreadItem, fallbackLabel: string): string {
  if (thread.status.kind === "working" && thread.progress) return thread.progress;
  if (thread.status.kind === "failed" && thread.error) return thread.error;
  return fallbackLabel;
}

export function SideThreadsStrip(props: SideThreadsStripProps) {
  const { t } = useText();
  const visible = createMemo(() => visibleSideThreads(props.threads));

  return (
    <Show when={visible().length > 0}>
      <section class="side-threads-strip" aria-label={t("conversation.threads.all")}>
        <div class="side-threads-strip-list">
          <For each={visible()} keyed={(thread) => thread.id}>
            {(thread) => {
              const status = () => thread().status;
              const statusText = () => threadStatusLabel(status(), t);
              const detail = () => threadDetail(thread(), statusText());
              const waitReason = () => {
                const current = status();
                return current.kind === "waiting" ? current.reason : undefined;
              };
              return (
                <Button
                  variant="ghost"
                  class="side-threads-strip-chip"
                  data-status={status().kind}
                  data-wait={waitReason()}
                  title={`${thread().title} — ${detail()}`}
                  onClick={() => props.onOpen(thread().id)}
                >
                  <ThreadStatusMark status={status()} unread={thread().unread} />
                  <span class="side-threads-strip-title">{thread().title}</span>
                  <Show when={detail()}>{(text) => <span class="side-threads-strip-detail">{text()}</span>}</Show>
                </Button>
              );
            }}
          </For>
        </div>
      </section>
    </Show>
  );
}
