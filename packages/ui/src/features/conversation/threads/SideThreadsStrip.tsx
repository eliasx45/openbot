import { Button, ContextMenu, X } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { formatTaskModelBadge } from "../composer-model-options";
import { ThreadArchiveItems } from "./ThreadArchiveItems";
import { ThreadModelBadge } from "./ThreadModelBadge";
import { ThreadStatusMark, threadStatusLabel } from "./ThreadStatusMark";
import type { ThreadItem } from "./thread-types";

export interface SideThreadsStripProps {
  threads: readonly ThreadItem[];
  onOpen: (id: string) => void;
  /** Fork #195: archives a thread: the × of a stopped or failed chip, and the chip's context menu. */
  onArchive?: ((id: string) => void) | undefined;
  onDelete?: ((id: string) => void) | undefined;
}

const VISIBLE_STATUSES = new Set<ThreadItem["status"]["kind"]>(["waiting", "working", "queued", "failed", "stopped"]);

/** Fork #195: a stopped or failed thread with no activity for a day leaves the strip by itself. */
const SETTLED_STATUSES = new Set<ThreadItem["status"]["kind"]>(["failed", "stopped"]);
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

const STATUS_PRIORITY: Record<ThreadItem["status"]["kind"], number> = {
  waiting: 0,
  failed: 1,
  working: 2,
  queued: 3,
  stopped: 4,
  awaiting: 5,
  idle: 6,
};

/** When a stopped or failed thread leaves the strip; undefined for live threads (they always show). */
function staleAt(thread: ThreadItem): number | undefined {
  if (!SETTLED_STATUSES.has(thread.status.kind)) return undefined;
  const updated = Date.parse(thread.updatedAt);
  return Number.isFinite(updated) ? updated + STALE_AFTER_MS : undefined;
}

export function visibleSideThreads(threads: readonly ThreadItem[], now: number = Date.now()): ThreadItem[] {
  return threads
    .filter((thread) => {
      if (thread.kind !== "side" || !VISIBLE_STATUSES.has(thread.status.kind)) return false;
      const stale = staleAt(thread);
      return stale === undefined || stale > now;
    })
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

function StripChip(props: {
  thread: ThreadItem;
  onOpen: (id: string) => void;
  onArchive: ((id: string) => void) | undefined;
  onDelete: ((id: string) => void) | undefined;
}) {
  const { t } = useText();
  const [menuOpen, setMenuOpen] = createSignal(false);
  const status = () => props.thread.status;
  const detail = () => threadDetail(props.thread, threadStatusLabel(status(), t));
  const modelBadge = () => formatTaskModelBadge(props.thread.provider, props.thread.model);
  const chipTitle = () => {
    const model = modelBadge();
    return model ? `${props.thread.title} (${model.tooltip}) — ${detail()}` : `${props.thread.title} — ${detail()}`;
  };
  const waitReason = () => {
    const current = status();
    return current.kind === "waiting" ? current.reason : undefined;
  };
  // Only a thread that is done can go: never one that works, waits or is queued.
  const dismiss = () => (SETTLED_STATUSES.has(status().kind) ? props.onArchive : undefined);
  const content = (): JSX.Element => (
    <>
      <Button
        variant="ghost"
        class="side-threads-strip-open"
        title={chipTitle()}
        onClick={() => props.onOpen(props.thread.id)}
      >
        <ThreadStatusMark status={status()} unread={props.thread.unread} />
        <span class="side-threads-strip-title">{props.thread.title}</span>
        <ThreadModelBadge provider={props.thread.provider} model={props.thread.model} />
        <Show when={detail()}>{(text) => <span class="side-threads-strip-detail">{text()}</span>}</Show>
      </Button>
      <Show when={dismiss()}>
        {(archive) => (
          <Button
            variant="ghost"
            class="side-threads-strip-dismiss"
            aria-label={t("conversation.threads.archiveThread", { title: props.thread.title })}
            title={t("conversation.threads.archive")}
            onClick={() => archive()(props.thread.id)}
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </Show>
    </>
  );
  return (
    <Show
      when={props.onArchive !== undefined || props.onDelete !== undefined}
      fallback={
        <div class="side-threads-strip-chip" data-status={status().kind} data-wait={waitReason()}>
          {content()}
        </div>
      }
    >
      <ContextMenu.Root modal={false} onOpenChange={setMenuOpen}>
        <ContextMenu.Trigger
          class="side-threads-strip-chip"
          data-status={status().kind}
          data-wait={waitReason()}
          data-menu-open={menuOpen() ? "" : undefined}
        >
          {content()}
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content class="agent-context-menu" aria-label={t("conversation.threads.actions")}>
            <ThreadArchiveItems thread={props.thread} onArchive={props.onArchive} onDelete={props.onDelete} />
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </Show>
  );
}

export function SideThreadsStrip(props: SideThreadsStripProps) {
  const { t } = useText();
  // Bumped when the next stopped or failed chip turns stale, so it leaves while the chat stays open.
  const [tick, setTick] = createSignal(0);
  const visible = createMemo(() => {
    tick();
    return visibleSideThreads(props.threads, Date.now());
  });
  createEffect(
    () => {
      let next: number | undefined;
      for (const thread of visible()) {
        const stale = staleAt(thread);
        if (stale !== undefined && (next === undefined || stale < next)) next = stale;
      }
      return next;
    },
    (next) => {
      if (next === undefined) return;
      const timer = setTimeout(() => setTick((value) => value + 1), Math.max(0, next - Date.now()) + 1_000);
      return () => clearTimeout(timer);
    },
  );

  return (
    <Show when={visible().length > 0}>
      <section class="side-threads-strip" aria-label={t("conversation.threads.all")}>
        <div class="side-threads-strip-list">
          <For each={visible()} keyed={(thread) => thread.id}>
            {(thread) => (
              <StripChip
                thread={thread()}
                onOpen={props.onOpen}
                onArchive={props.onArchive}
                onDelete={props.onDelete}
              />
            )}
          </For>
        </div>
      </section>
    </Show>
  );
}
