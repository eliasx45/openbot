/**
 * Fork (WP-NOTES): tracks a `/`, `@` or `#` typed at the start of a line or after a space, and the query typed
 * after it, so the slash, mention, date and tag menus can open at the caret. A `/` inside a word (a URL,
 * 11/10) never opens a menu. In a to-do line `@` picks a due date instead of a mention (Woday).
 */
import { Plugin, PluginKey, type Transaction } from "prosemirror-state";
import { ReplaceStep } from "prosemirror-transform";
import { noteSchema } from "./note-schema";

type SuggestKind = "slash" | "mention" | "date" | "tag";

export interface SuggestState {
  kind: SuggestKind;
  /** Position of the trigger character. */
  from: number;
  /** Position after the query (the caret). */
  to: number;
  query: string;
}

export const suggestKey = new PluginKey<SuggestState | null>("note-suggest");

const TRIGGERS: Record<string, SuggestKind> = { "/": "slash", "@": "mention", "#": "tag" };

function isSuggestState(value: unknown): value is SuggestState {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "from" in value &&
    "to" in value &&
    "query" in value &&
    typeof value.from === "number"
  );
}

export function closeSuggest(tr: Transaction): Transaction {
  return tr.setMeta(suggestKey, "close");
}

function typedTrigger(tr: Transaction): string | null {
  if (tr.steps.length !== 1) return null;
  const step = tr.steps[0];
  if (!(step instanceof ReplaceStep)) return null;
  const text = step.slice.content.textBetween(0, step.slice.content.size);
  return text in TRIGGERS ? text : null;
}

export function noteSuggestPlugin(): Plugin<SuggestState | null> {
  return new Plugin<SuggestState | null>({
    key: suggestKey,
    state: {
      init: () => null,
      apply(tr, previous, _old, state) {
        if (tr.getMeta(suggestKey) === "close") return null;
        const opened = tr.getMeta(suggestKey);
        if (isSuggestState(opened)) return opened;
        const { selection } = state;
        if (!selection.empty) return null;
        const head = selection.head;
        const $head = selection.$head;
        if ($head.depth !== 1 || $head.parent.type === noteSchema.nodes.code_block) return null;
        if (previous) {
          const from = tr.mapping.map(previous.from);
          if (head <= from || from < $head.start()) return null;
          const trigger = state.doc.textBetween(from, from + 1);
          if (!(trigger in TRIGGERS)) return null;
          const query = state.doc.textBetween(from + 1, head, "\n", "\n");
          const spaced = /\s/u.test(query);
          if (query.includes("\n") || query.length > 40) return null;
          if ((previous.kind === "slash" || previous.kind === "tag") && spaced) return null;
          if (previous.kind === "date" && query.length > 20) return null;
          return { ...previous, from, to: head, query };
        }
        const trigger = typedTrigger(tr);
        if (!trigger || head < 1) return null;
        const from = head - 1;
        if (state.doc.textBetween(from, head) !== trigger) return null;
        const before = from > $head.start() ? state.doc.textBetween(from - 1, from) : "";
        if (before !== "" && !/\s/u.test(before)) return null;
        let kind = TRIGGERS[trigger];
        if (!kind) return null;
        if (kind === "mention" && $head.parent.type === noteSchema.nodes.task) kind = "date";
        return { kind, from, to: head, query: "" };
      },
    },
  });
}
