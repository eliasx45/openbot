import { Input } from "@openbot/ui";
import { createMemo, createSignal, For, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarCard } from "./CalendarCard";
import { CalendarGridContext } from "./calendar-grid-context";
import type { CalendarItem } from "./calendar-model";

/**
 * Woday's right-sidebar Inbox: undated tasks to drag onto a time slot, a day, or the This week / This month
 * strip. Rows skip layout and paint while off screen (`content-visibility`), so a long Inbox stays cheap.
 */
export function CalendarInbox(props: {
  items: readonly CalendarItem[];
  total?: number | undefined;
  /** Fork (ux sweep): the first read has not answered; no count and no empty note yet. */
  loading?: boolean | undefined;
  onCreate?: ((title: string) => void) | undefined;
}) {
  const { t, format } = useText();
  const ctx = useContext(CalendarGridContext);
  const [draft, setDraft] = createSignal("");
  const dragging = createMemo(() => ctx.drag()?.item.inbox === true);
  return (
    <aside
      class="cal-inbox"
      aria-labelledby="cal-inbox-heading"
      data-cal-zone="inbox"
      data-dragging={dragging() ? "" : undefined}
    >
      <h3 id="cal-inbox-heading" class="cal-inbox-title">
        {t("app.calendar.inbox")}
        <span class="cal-inbox-count">{props.loading ? "" : format.number(props.total ?? props.items.length)}</span>
      </h3>
      <Show when={props.onCreate}>
        {(create) => (
          <form
            class="cal-inbox-new"
            onSubmit={(event) => {
              event.preventDefault();
              const title = draft().trim();
              if (!title) return;
              create()(title);
              setDraft("");
            }}
          >
            <Input
              size="sm"
              value={draft()}
              placeholder={t("app.calendar.inboxNew")}
              aria-label={t("app.calendar.inboxNewLabel")}
              onValueChange={setDraft}
            />
          </form>
        )}
      </Show>
      <Show
        when={props.items.length > 0}
        fallback={
          <Show when={!props.loading}>
            <p class="cal-inbox-empty">{t("app.calendar.inboxEmpty")}</p>
          </Show>
        }
      >
        <ul class="cal-inbox-list">
          <For each={props.items} keyed={(item) => item.key}>
            {(item) => (
              <li class="cal-inbox-row">
                <CalendarCard item={item()} variant="chip" />
              </li>
            )}
          </For>
        </ul>
        <Show when={(props.total ?? 0) > props.items.length}>
          <p class="cal-inbox-more">
            {t("app.calendar.inboxMore", {
              shown: format.number(props.items.length),
              total: format.number(props.total ?? 0),
            })}
          </p>
        </Show>
      </Show>
    </aside>
  );
}
