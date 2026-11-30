/**
 * Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): answers at the end of a note's lines (Woday's docs
 * "Magic Lines ✦" and "Magic Lines actions", video 2124904553032343732).
 *
 * - The calculator answers every editor with no AI: `= 5 800` at the right edge, a ghost result at ~40 % ink
 *   after a trailing `=` (Tab writes it), the old answer struck through while the expression is unfinished.
 * - With the note's setup on, the note's bot answers the lines that changed, after a pause (never per
 *   keystroke): a skeleton pill fades in (WP-MOTION `LineSkeleton`), then the answer swaps in one frame and the
 *   header totals change in the same frame. An edited line's answer is struck until its new answer comes.
 * - Answers: a value (`~` = estimate), a suggestion (Tab takes it), a short note, a fix (the correction card:
 *   Dismiss / Apply fix / a hint), `→ Task · tomorrow` and `→ Event · Nov 28 14:00` chips (a real item and the
 *   line change in one undo step), `?`, and a value you typed yourself (a red dot, never recalculated).
 * - Labels (`Expenses:`) and headings start sections; headings show their subtotal and the badge row one total
 *   per unit. The app adds up, never the AI.
 */
import type { PlannerOp } from "@openbot/contracts/planner";
import { formatMagicValue, type MagicCalcContext, type MagicRates } from "@openbot/contracts/planner-magic-calc";
import {
  DEFAULT_MAGIC_LINES_SETTINGS,
  effectiveNoteMagic,
  type MagicAnswer,
  type MagicBot,
  type MagicLineInput,
  type MagicLinesSettings,
  type MagicTotal,
  magicBuiltinPreset,
  magicChipText,
  magicConfigKey,
  magicDocLines,
  magicGoal,
  magicLineHash,
  magicTotals,
  type PlannerNoteMagic,
} from "@openbot/contracts/planner-magic-lines";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import type { EditorState } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { Button } from "../../../button";
import { Input } from "../../../form";
import { Clock3, CornerDownLeft, Flame, RefreshCw, Sigma, Sparkles, Trash2, Wallet } from "../../../icons";
import { AnchoredPopover } from "../../../planner-motion/AnchoredPopover";
import { LineSkeleton } from "../../../planner-motion/LineSkeleton";
import { currentText } from "../../../text";
import type { MenuItem } from "../NoteMenus";
import type { NoteExtension, NoteExtensionContext, NoteExtensionFactory } from "../note-extension";
import type { NoteLine, NoteLineDecoratorApi } from "../note-line-decorations";
import type { NotesHost } from "../notes-host";
import { MagicSetupSheet } from "./MagicSetupSheet";
import type { MagicLinesHost } from "./magic-host";
import {
  dispatchMagic,
  type MagicDisplay,
  type MagicRec,
  magicLinesPlugin,
  magicRecAt,
  magicRecById,
  magicRecs,
  magicRecValue,
  magicSectionAt,
} from "./magic-plugin";

/** Lines asked on opening a note that has none cached yet (the rest wait for an edit or Recompute). */
const OPEN_ASK_LIMIT = 40;
/** The line being typed waits a little longer than lines the caret left (Woday: "after a short pause"). */
const CARET_LINE_EXTRA_MS = 400;

function newId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function addMinutes(date: string, time: string, minutes: number): string {
  const start = Date.parse(`${date}T${time}:00Z`);
  return new Date(start + minutes * 60_000).toISOString().slice(0, 16);
}

export interface MagicLinesOptions {
  host: MagicLinesHost;
  notes: NotesHost;
}

/** Magic Lines for every note the notes page opens (and task and day notes: the calculator, AI when on). */
export function magicLinesExtension(options: MagicLinesOptions): NoteExtensionFactory {
  return (context) => createMagicLines(options, context);
}

interface Controller {
  open: (id: string, anchor: HTMLElement) => void;
  chip: (id: string) => void;
  subtotal: (id: string) => string;
  botName: (id: string | undefined) => string;
  today: () => string;
}

function UnitIcon(props: { unit: string | null }) {
  const unit = () => props.unit ?? "";
  return (
    <Show
      when={unit() === "kcal"}
      fallback={
        <Show
          when={unit() === "min"}
          fallback={
            <Show when={/^[A-Z]{3}$/u.test(unit())} fallback={<Sigma aria-hidden="true" />}>
              <Wallet aria-hidden="true" />
            </Show>
          }
        >
          <Clock3 aria-hidden="true" />
        </Show>
      }
    >
      <Flame aria-hidden="true" />
    </Show>
  );
}

/** One line's widget: the ghost after the caret, or the answer at the right edge. */
function AnswerSlot(props: { rec: MagicRec; display: MagicDisplay; controller: Controller }) {
  const t = currentText().t;
  const keep = (event: MouseEvent) => event.preventDefault();
  const open = (event: MouseEvent) => {
    if (event.currentTarget instanceof HTMLElement) props.controller.open(props.rec.id, event.currentTarget);
  };
  const display = props.display;
  if (display.type === "ghost")
    return (
      <span class="ml-ghost" title={t("app.magicLines.ghostLabel", { value: display.text })}>
        {`${props.rec.text.endsWith(" ") ? "" : " "}${display.text}`}
      </span>
    );
  if (display.type === "heading")
    return (
      <Show when={props.controller.subtotal(props.rec.id)}>{(text) => <span class="ml-subtotal">{text()}</span>}</Show>
    );
  if (display.type === "pending")
    return (
      <LineSkeleton pending pendingLabel={t("app.magicLines.working")} class="ml-answer-slot">
        {null}
      </LineSkeleton>
    );
  if (display.type === "calc")
    return (
      <LineSkeleton
        pending={false}
        stale={display.stale}
        pendingLabel={t("app.magicLines.working")}
        class="ml-answer-slot"
      >
        <Button
          variant="ghost"
          size="xs"
          type="button"
          class="ml-answer"
          data-kind="calc"
          onMouseDown={keep}
          onClick={open}
        >
          {display.text}
        </Button>
      </LineSkeleton>
    );
  if (display.type !== "answer") return null;
  const answer = display.answer;
  if (answer.kind === "task" || answer.kind === "event")
    return (
      <span class="ml-answer-slot">
        <Button
          variant="ghost"
          size="xs"
          type="button"
          class="ml-chip"
          data-kind={answer.kind}
          data-stale={display.stale ? "" : undefined}
          onMouseDown={keep}
          onClick={() => props.controller.chip(props.rec.id)}
        >
          {magicChipText(answer, props.controller.today())}
        </Button>
      </span>
    );
  const suggestion = answer.kind === "suggestion" || Boolean(answer.suggestedBy);
  return (
    <LineSkeleton
      pending={false}
      stale={display.stale}
      pendingLabel={t("app.magicLines.working")}
      class="ml-answer-slot"
    >
      <Button
        variant="ghost"
        size="xs"
        type="button"
        class="ml-answer"
        data-kind={suggestion ? "suggestion" : answer.kind}
        data-source={answer.source}
        onMouseDown={keep}
        onClick={open}
        aria-label={
          answer.kind === "question"
            ? t("app.magicLines.questionLabel")
            : answer.source === "user"
              ? t("app.magicLines.userValueLabel", { value: answer.text })
              : undefined
        }
      >
        <Show when={answer.source === "user"}>
          <span class="ml-dot" aria-hidden="true" />
        </Show>
        {answer.text}
        <Show when={suggestion}>
          <span class="ml-tab-hint" aria-hidden="true">
            ⇥
          </span>
        </Show>
      </Button>
    </LineSkeleton>
  );
}

/** The answer editor: the correction card for a fix, otherwise value, breakdown, hint and actions. */
function AnswerEditor(props: {
  rec: MagicRec;
  anchor: HTMLElement;
  botName: string;
  onClose: () => void;
  onValue: (value: number) => void;
  onHint: (hint: string) => void;
  onRecompute: () => void;
  onInsert: () => void;
  onDelete: () => void;
  onApplyFix: (line: string) => void;
  onDismiss: () => void;
  onAccept: () => void;
}) {
  const t = currentText().t;
  const answer = () => props.rec.ai?.answer ?? null;
  const calcText = () => {
    const calc = props.rec.calc?.kind === "result" ? props.rec.calc : props.rec.lastCalc;
    return calc ? calc.text : null;
  };
  const fix = () => {
    const current = answer();
    return current?.kind === "fix" ? current.fix : undefined;
  };
  const [fixLine, setFixLine] = createSignal(untrack(() => fix()?.line ?? ""));
  const [hint, setHint] = createSignal("");
  const [value, setValue] = createSignal(untrack(() => (answer()?.value !== undefined ? String(answer()?.value) : "")));
  const hintField = (
    <form
      class="ml-hint"
      onSubmit={(event) => {
        event.preventDefault();
        if (hint().trim()) props.onHint(hint().trim());
      }}
    >
      <Input
        class="ml-input"
        value={hint()}
        placeholder={t("app.magicLines.hintPlaceholder", { bot: props.botName })}
        aria-label={t("app.magicLines.hintPlaceholder", { bot: props.botName })}
        onInput={(event) => setHint(event.currentTarget.value)}
      />
    </form>
  );
  return (
    <AnchoredPopover
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      anchor={props.anchor}
      placement={fix() ? "top" : "bottom-end"}
      size={fix() ? "large" : "normal"}
      label={fix() ? t("app.magicLines.correctionTitle", { bot: props.botName }) : t("app.magicLines.answerTitle")}
      class="ml-editor"
    >
      <Show
        when={fix()}
        fallback={
          <div class="ml-editor-body">
            <p class="ml-editor-title">{t("app.magicLines.answerTitle")}</p>
            <Show when={calcText()}>
              {(text) => <p class="ml-editor-line">{t("app.magicLines.calcExplain", { value: text() })}</p>}
            </Show>
            <Show when={!calcText()}>
              <form
                class="ml-value"
                onSubmit={(event) => {
                  event.preventDefault();
                  const number = Number(value().replace(/[\s,]/gu, ""));
                  if (value().trim() !== "" && Number.isFinite(number)) props.onValue(number);
                }}
              >
                <Input
                  class="ml-input"
                  value={value()}
                  placeholder={t("app.magicLines.valuePlaceholder")}
                  aria-label={t("app.magicLines.value")}
                  onInput={(event) => setValue(event.currentTarget.value)}
                />
                <Show when={answer()?.unit}>{(unit) => <span class="ml-unit">{unit()}</span>}</Show>
              </form>
              <Show when={answer()?.breakdown}>{(text) => <p class="ml-editor-line">{text()}</p>}</Show>
              <Show when={answer()?.kind === "note" || answer()?.kind === "question"}>
                <p class="ml-editor-line">{answer()?.text === "?" ? "" : answer()?.text}</p>
              </Show>
              {hintField}
            </Show>
            <div class="ml-editor-actions">
              <Show when={answer()?.kind === "suggestion" || answer()?.suggestedBy}>
                <Button variant="default" size="sm" type="button" onClick={props.onAccept}>
                  {t("app.magicLines.accept")}
                </Button>
              </Show>
              <Show when={!calcText()}>
                <Button variant="ghost" size="sm" type="button" onClick={props.onRecompute}>
                  <RefreshCw aria-hidden="true" />
                  {t("app.magicLines.recompute")}
                </Button>
              </Show>
              <Button variant="ghost" size="sm" type="button" onClick={props.onInsert}>
                <CornerDownLeft aria-hidden="true" />
                {t("app.magicLines.insertAsText")}
              </Button>
              <Show when={!calcText()}>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  aria-label={t("app.magicLines.deleteAnswer")}
                  onClick={props.onDelete}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </Show>
            </div>
          </div>
        }
      >
        {(current) => (
          <div class="ml-editor-body ml-correction">
            <p class="ml-editor-title">{t("app.magicLines.correctionTitle", { bot: props.botName })}</p>
            <p class="ml-editor-line">{current().why}</p>
            <Input
              class="ml-input ml-fix-line"
              value={fixLine()}
              aria-label={t("app.magicLines.fixLine")}
              onInput={(event) => setFixLine(event.currentTarget.value)}
            />
            {hintField}
            <div class="ml-editor-actions ml-correction-actions">
              <Button variant="secondary" size="sm" type="button" onClick={props.onDismiss}>
                {t("app.magicLines.dismiss")}
              </Button>
              <Button variant="default" size="sm" type="button" onClick={() => props.onApplyFix(fixLine())}>
                {t("app.magicLines.applyFix")}
              </Button>
            </div>
          </div>
        )}
      </Show>
    </AnchoredPopover>
  );
}

function TotalCard(props: {
  total: MagicTotal;
  anchor: HTMLElement;
  goal: { value: number; unit: string } | null;
  sections: { name: string; text: string }[];
  onClose: () => void;
}) {
  const t = currentText().t;
  const unit = () => props.total.unit ?? undefined;
  const goal = () => (props.goal && props.goal.unit === props.total.unit ? props.goal.value : null);
  return (
    <AnchoredPopover
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      anchor={props.anchor}
      placement="bottom-start"
      label={t("app.magicLines.totalTitle")}
      class="ml-total-card"
    >
      <div class="ml-editor-body">
        <p class="ml-editor-title">{t("app.magicLines.totalTitle")}</p>
        <p class="ml-total-value">{formatMagicValue(props.total.total, unit(), false, true)}</p>
        <p class="ml-editor-line">{t("app.magicLines.totalLines", { count: props.total.count })}</p>
        <Show when={goal()}>
          {(target) => (
            <p class="ml-editor-line" data-over={props.total.total > target() ? "true" : "false"}>
              {props.total.total > target()
                ? t("app.magicLines.goalOver", {
                    goal: formatMagicValue(target(), unit(), false, true),
                    amount: formatMagicValue(props.total.total - target(), unit(), false, true),
                  })
                : t("app.magicLines.goalLeft", {
                    goal: formatMagicValue(target(), unit(), false, true),
                    amount: formatMagicValue(target() - props.total.total, unit(), false, true),
                  })}
            </p>
          )}
        </Show>
        <Show when={props.sections.length > 0}>
          <ul class="ml-breakdown">
            <For each={props.sections}>
              {(section) => (
                <li>
                  <span>{section.name || t("app.magicLines.noSection")}</span>
                  <span>{section.text}</span>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </AnchoredPopover>
  );
}

function createMagicLines(options: MagicLinesOptions, context: NoteExtensionContext): NoteExtension {
  const t = currentText().t;
  const [settings, setSettings] = createSignal<MagicLinesSettings>(DEFAULT_MAGIC_LINES_SETTINGS);
  const [rates, setRates] = createSignal<MagicRates | null>(null);
  const [bot, setBot] = createSignal<MagicBot | null>(null);
  const [totals, setTotals] = createSignal<MagicTotal[]>([]);
  const [subtotals, setSubtotals] = createSignal<Record<string, string>>({});
  const [editing, setEditing] = createSignal<{ id: string; anchor: HTMLElement } | null>(null);
  const [sheet, setSheet] = createSignal<HTMLElement | null>(null);
  const [totalOpen, setTotalOpen] = createSignal<{ unit: string | null; anchor: HTMLElement } | null>(null);
  const [notice, setNotice] = createSignal("");
  const [revision, setRevision] = createSignal(0);
  let api: NoteLineDecoratorApi | null = null;
  let disposed = false;
  let presetBadge: HTMLElement | undefined;
  const view = (): EditorView | null => api?.view() ?? null;
  const noteId = (): string | null => api?.noteId() ?? context.note()?.id ?? null;
  const magic = createMemo(() => effectiveNoteMagic(context.note()?.magic, settings()));
  const configKey = createMemo(() => {
    const current = magic();
    return current && current.level !== "quiet" ? magicConfigKey(current) : null;
  });
  const online = () => options.host.online?.() ?? (typeof navigator === "undefined" || navigator.onLine !== false);
  const calcContext = (): MagicCalcContext => ({ today: options.notes.today(), rates: untrack(rates) });

  /** Answers fetched this session, by hash (the cache in the database is the lasting one). */
  const known = new Map<string, MagicAnswer | null>();

  const computeTotals = (state: EditorState) => {
    const counted: { value: number; unit?: string | undefined }[] = [];
    const perHeading = new Map<string, { value: number; unit?: string | undefined }[]>();
    let heading: string | null = null;
    for (const { rec } of magicRecs(state)) {
      if (rec.role === "heading") {
        heading = rec.id;
        perHeading.set(rec.id, []);
        continue;
      }
      const value = magicRecValue(rec);
      if (!value) continue;
      counted.push(value);
      if (heading) perHeading.get(heading)?.push(value);
    }
    setTotals(magicTotals(counted));
    const next: Record<string, string> = {};
    for (const [id, values] of perHeading)
      if (values.length > 0)
        next[id] = magicTotals(values)
          .map((total) => formatMagicValue(total.total, total.unit ?? undefined, false, true))
          .join(" · ");
    setSubtotals(next);
  };

  const lineInput = (state: EditorState, pos: number, rec: MagicRec, key: string, hint?: string): MagicLineInput => {
    const section = magicSectionAt(state.doc, pos);
    return {
      id: rec.id,
      hash: magicLineHash(key, section, rec.text),
      text: rec.text,
      ...(section ? { section } : {}),
      ...(hint ? { hint } : {}),
    };
  };

  const queue = new Set<string>();
  let askTimer: ReturnType<typeof setTimeout> | undefined;

  /** Asks the bot for the queued lines (cached answers come at once, the rest after one call). */
  const flushAsk = async (force = false, hints: Map<string, string> = new Map()) => {
    const current = view();
    const key = configKey();
    const id = noteId();
    const ids = [...queue];
    queue.clear();
    if (!current || !key || !id || ids.length === 0) return;
    const state = current.state;
    const lines: MagicLineInput[] = [];
    const immediate: { id: string; ai: MagicRec["ai"] }[] = [];
    for (const lineId of ids) {
      const found = magicRecById(state, lineId);
      if (found?.rec.role !== "text" || found.rec.calc) continue;
      const { rec } = found;
      if (!force && rec.ai?.answer?.source === "user") continue;
      if (!force && rec.ai && rec.ai.text === rec.text) continue;
      const input = lineInput(state, found.pos, rec, key, hints.get(lineId));
      if (!force && known.has(input.hash)) {
        immediate.push({ id: lineId, ai: { answer: known.get(input.hash) ?? null, text: rec.text, hash: input.hash } });
        continue;
      }
      lines.push(input);
    }
    if (immediate.length > 0) dispatchMagic(current, { type: "answers", entries: immediate });
    if (lines.length === 0) return;
    if (!online()) {
      setNotice(t("app.magicLines.offline"));
      return;
    }
    dispatchMagic(current, { type: "pending", ids: lines.map((line) => line.id), on: true });
    const result = await options.host
      .ask({ noteId: id, lines, ...(force ? { force: true } : {}) })
      .catch((cause: unknown) => ({
        status: "failed" as const,
        answers: {},
        message: cause instanceof Error ? cause.message : String(cause),
      }));
    const after = view();
    if (disposed || !after) return;
    if (result.status === "budget") setNotice(t("app.magicLines.budget"));
    else if (result.status === "failed") setNotice(result.message ?? t("app.magicLines.failed"));
    else setNotice("");
    if ("botId" in result && result.botId && "botName" in result && result.botName)
      setBot({ id: result.botId, name: result.botName });
    const answers: Record<string, MagicAnswer | null> = result.answers;
    const answered: { id: string; ai: MagicRec["ai"] }[] = [];
    const unanswered: string[] = [];
    for (const line of lines) {
      if (line.id in answers) {
        const answer = answers[line.id] ?? null;
        known.set(line.hash, answer);
        answered.push({ id: line.id, ai: { answer, text: line.text, hash: line.hash } });
      } else unanswered.push(line.id);
    }
    // One transaction: every answer swaps in, and the totals follow, in the same frame.
    if (answered.length > 0) dispatchMagic(after, { type: "answers", entries: answered });
    if (unanswered.length > 0) dispatchMagic(after, { type: "pending", ids: unanswered, on: false });
  };

  const scheduleAsk = (lines: readonly NoteLine[]) => {
    const current = view();
    if (!current || !configKey()) return;
    const state = current.state;
    let caretLine = false;
    const head = state.selection.head;
    for (const line of lines) {
      const found = magicRecAt(state, line.pos);
      if (found?.rec.role !== "text" || found.rec.calc) continue;
      queue.add(found.rec.id);
      const node = state.doc.nodeAt(found.pos);
      if (node && head >= found.pos && head <= found.pos + node.nodeSize) caretLine = true;
    }
    if (queue.size === 0) return;
    clearTimeout(askTimer);
    askTimer = setTimeout(() => void flushAsk(), caretLine ? CARET_LINE_EXTRA_MS : 0);
  };

  /** Opening a note, or a new setup: cached answers for every line, then the first lines without one. */
  let loadedKey: string | null | undefined;
  const loadAll = async () => {
    const current = view();
    if (!current) return;
    const key = configKey();
    if (loadedKey !== undefined && loadedKey !== key) dispatchMagic(current, { type: "clear-ai" });
    loadedKey = key;
    const id = noteId();
    void (id ? options.host.bot(id) : Promise.resolve(null))
      .then((found) => !disposed && setBot(found))
      .catch(() => undefined);
    if (!key || !id) return;
    const state = current.state;
    const blocks: { type: string; text: string }[] = [];
    state.doc.forEach((node) => {
      blocks.push({ type: node.type.name, text: node.textContent });
    });
    const docLines = magicDocLines(blocks);
    const byPos = new Map<number, string>();
    let index = 0;
    state.doc.forEach((_node, pos) => {
      byPos.set(pos, docLines[index]?.section ?? "");
      index += 1;
    });
    const wanted: { rec: MagicRec; hash: string; section: string }[] = [];
    for (const { pos, rec } of magicRecs(state)) {
      if (rec.role !== "text" || rec.calc) continue;
      const section = byPos.get(pos) ?? "";
      wanted.push({ rec, hash: magicLineHash(key, section, rec.text), section });
    }
    if (wanted.length === 0) return;
    const cached = await options.host.cached({ noteId: id, hashes: wanted.map((entry) => entry.hash) }).catch(() => []);
    const after = view();
    if (disposed || !after || configKey() !== key) return;
    for (const entry of cached) known.set(entry.hash, entry.answer);
    const entries: { id: string; ai: MagicRec["ai"] }[] = [];
    const missing: string[] = [];
    for (const entry of wanted) {
      if (known.has(entry.hash))
        entries.push({
          id: entry.rec.id,
          ai: { answer: known.get(entry.hash) ?? null, text: entry.rec.text, hash: entry.hash },
        });
      else if (missing.length < OPEN_ASK_LIMIT) missing.push(entry.rec.id);
    }
    if (entries.length > 0) dispatchMagic(after, { type: "answers", entries });
    for (const lineId of missing) queue.add(lineId);
    if (missing.length > 0) void flushAsk();
  };

  const withRec = (id: string, run: (found: { pos: number; rec: MagicRec }, view: EditorView) => void) => {
    const current = view();
    const found = current ? magicRecById(current.state, id) : null;
    if (current && found) run(found, current);
  };

  const hashOf = (state: EditorState, pos: number, rec: MagicRec): string | null => {
    const key = configKey();
    return key ? lineInput(state, pos, rec, key).hash : null;
  };

  const storeAnswer = (id: string, answer: MagicAnswer | null) =>
    withRec(id, (found, current) => {
      const hash = hashOf(current.state, found.pos, found.rec);
      const note = noteId();
      dispatchMagic(current, {
        type: "answers",
        entries: [{ id, ai: { answer, text: found.rec.text, hash: hash ?? "" } }],
      });
      if (hash) known.set(hash, answer);
      if (hash && note) void options.host.store({ noteId: note, entries: [{ hash, answer }] }).catch(() => undefined);
    });

  const accept = (id: string) =>
    withRec(id, (found) => {
      const answer = found.rec.ai?.answer;
      if (!answer) return;
      const { suggestedBy: _agent, ...rest } = answer;
      storeAnswer(id, { ...rest, kind: "value" });
    });

  const ask = (id: string, hint?: string) =>
    withRec(id, (found) => {
      queue.add(found.rec.id);
      void flushAsk(true, hint ? new Map([[found.rec.id, hint]]) : new Map());
    });

  const replaceLine = (id: string, text: string) =>
    withRec(id, (found, current) => {
      const node = current.state.doc.nodeAt(found.pos);
      if (!node) return;
      const tr = current.state.tr.replaceWith(
        found.pos + 1,
        found.pos + node.nodeSize - 1,
        text ? current.state.schema.text(text) : [],
      );
      current.dispatch(tr.scrollIntoView());
      current.focus();
    });

  /** → Task: the line becomes a real task line; → Event: an event line below it. One planner change. */
  const chip = (id: string) =>
    withRec(id, (found, current) => {
      const answer = found.rec.ai?.answer;
      const note = noteId();
      const node = current.state.doc.nodeAt(found.pos);
      if (!answer || !node || !api || (answer.kind !== "task" && answer.kind !== "event")) return;
      const schema = current.state.schema;
      const itemId = newId();
      const links = note ? [{ kind: "note" as const, id: note }] : [];
      const ops: PlannerOp[] = [];
      // The chip did its job: the line keeps no answer (stored, so it is not suggested again for this text).
      storeAnswer(id, null);
      const tr = current.state.tr;
      if (answer.kind === "task") {
        const title = found.rec.text.trim() || answer.title || "";
        if (node.type === schema.nodes.task && node.attrs.live && node.attrs.id) {
          ops.push({
            kind: "update",
            entity: "task",
            id: String(node.attrs.id),
            patch: {
              due: answer.due ? { date: answer.due.date, ...(answer.due.time ? { time: answer.due.time } : {}) } : null,
            },
          });
        } else {
          tr.setNodeMarkup(found.pos, schema.nodes.task, {
            indent: node.attrs.indent ?? 0,
            id: itemId,
            live: true,
            done: false,
          });
          ops.push({
            kind: "create",
            entity: "task",
            item: {
              id: itemId,
              title,
              source: "magic-line",
              links,
              ...(answer.due
                ? { due: { date: answer.due.date, ...(answer.due.time ? { time: answer.due.time } : {}) } }
                : {}),
              ...(answer.minutes ? { durationMin: answer.minutes } : {}),
            },
          });
        }
      } else if (answer.due) {
        const title = answer.title ?? found.rec.text.trim();
        const time = answer.due.time;
        const start = time ? `${answer.due.date}T${time}` : `${answer.due.date}T00:00`;
        const end = time ? addMinutes(answer.due.date, time, answer.minutes ?? 60) : `${answer.due.date}T23:59`;
        const eventLine = schema.nodes.event;
        if (!eventLine) return;
        tr.insert(found.pos + node.nodeSize, eventLine.create({ id: itemId, live: true }, schema.text(title)));
        ops.push({
          kind: "create",
          entity: "event",
          item: { id: itemId, title, start, end, allDay: !time, source: "magic-line", links },
        });
      }
      if (ops.length === 0) return;
      current.dispatch(tr);
      void api.commit(ops).then((result) => {
        if (!result) setNotice(t("app.magicLines.chipFailed"));
      });
    });

  const controller: Controller = {
    open: (id, anchor) => setEditing({ id, anchor }),
    chip,
    subtotal: (id) => subtotals()[id] ?? "",
    botName: (id) =>
      id ? (options.host.bots().find((entry) => entry.id === id)?.name ?? bot()?.name ?? "") : (bot()?.name ?? ""),
    today: () => options.notes.today(),
  };

  const openSheet = (anchor: HTMLElement | undefined) => {
    const target = anchor ?? presetBadge ?? context.plusAnchor?.();
    if (target) setSheet(target);
  };

  const toggle = () => {
    const note = context.note();
    if (!note) return;
    if (!note.magic) {
      openSheet(undefined);
      return;
    }
    void options.notes.apply({
      kind: "update",
      entity: "note",
      id: note.id,
      patch: { magic: { ...note.magic, enabled: !note.magic.enabled } },
    });
  };

  const plugin = magicLinesPlugin({
    ctx: calcContext,
    newId,
    render: (rec, display, host) =>
      render(() => <AnswerSlot rec={rec} display={display} controller={controller} />, host),
    onTab: (rec) => {
      const answer = rec.ai?.answer;
      if (!answer || rec.ai?.text !== rec.text || (answer.kind !== "suggestion" && !answer.suggestedBy)) return false;
      accept(rec.id);
      return true;
    },
    onToggle: () => toggle(),
    onValues: (state) => {
      computeTotals(state);
      setRevision((value) => value + 1);
    },
  });

  // A new setup (preset, instructions, level, on/off): answers for the old one go, the new ones load.
  createEffect(
    () => configKey(),
    () => {
      if (api) void loadAll();
    },
  );

  onCleanup(() => {
    disposed = true;
    clearTimeout(askTimer);
  });

  const decorator = {
    id: "magic-lines",
    plugins: [plugin],
    attach(next: NoteLineDecoratorApi) {
      api = next;
      const current = next.view();
      if (current) computeTotals(current.state);
      void options.host
        .settings()
        .then((loaded) => !disposed && setSettings(loaded))
        .catch(() => undefined);
      void options.host
        .rates()
        .then((loaded) => {
          if (disposed || !loaded) return;
          setRates(loaded);
          const now = view();
          if (now) dispatchMagic(now, { type: "recalc" });
        })
        .catch(() => undefined);
      void loadAll();
      const stop = next.onLinesChanged((lines) => scheduleAsk(lines));
      return () => {
        stop();
        api = null;
      };
    },
  };

  const presetName = () => {
    const current = magic();
    if (!current) return "";
    return current.preset === "custom"
      ? t("app.magicLines.custom")
      : (magicBuiltinPreset(current.preset)?.name ?? t("app.magicLines.custom"));
  };

  const sections = (unit: string | null) => {
    revision();
    const current = view();
    if (!current) return [];
    const sums = new Map<string, number>();
    for (const { pos, rec } of magicRecs(current.state)) {
      const value = magicRecValue(rec);
      if (!value || (value.unit ?? null) !== unit) continue;
      const name = magicSectionAt(current.state.doc, pos);
      sums.set(name, (sums.get(name) ?? 0) + value.value);
    }
    return [...sums].map(([name, total]) => ({ name, text: formatMagicValue(total, unit ?? undefined, false, true) }));
  };

  const editingRec = () => {
    revision();
    const open = editing();
    const current = view();
    return open && current ? (magicRecById(current.state, open.id)?.rec ?? null) : null;
  };

  const close = () => setEditing(null);

  return {
    decorators: [decorator],
    plusItems: (): MenuItem[] =>
      context.note()
        ? [
            {
              key: "magic-lines",
              label: t("app.magicLines.menu"),
              hint: "⌥⌘K",
              icon: () => <Sparkles aria-hidden="true" />,
              run: () => openSheet(context.plusAnchor?.()),
            },
          ]
        : [],
    badges: (): JSX.Element => (
      <>
        <Show when={magic()}>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            class="nb-badge nb-badge-button ml-preset-badge"
            ref={(element: HTMLButtonElement) => {
              presetBadge = element;
            }}
            title={notice() || undefined}
            data-notice={notice() ? "true" : undefined}
            onClick={() => openSheet(presetBadge)}
          >
            <Sparkles aria-hidden="true" />
            {presetName()}
          </Button>
        </Show>
        <For each={totals()}>
          {(total) => (
            <Button
              variant="ghost"
              size="xs"
              type="button"
              class="nb-badge nb-badge-button ml-total"
              data-unit={total.unit ?? "none"}
              onClick={(event) => setTotalOpen({ unit: total.unit, anchor: event.currentTarget })}
            >
              <UnitIcon unit={total.unit} />
              {formatMagicValue(total.total, total.unit ?? undefined, false, true)}
            </Button>
          )}
        </For>
      </>
    ),
    layer: (): JSX.Element => (
      <>
        <Show when={editing()} keyed>
          {(open) => (
            <Show when={editingRec()} keyed>
              {(rec) => (
                <AnswerEditor
                  rec={rec}
                  anchor={open.anchor}
                  botName={controller.botName(rec.ai?.answer?.botId) || t("app.magicLines.botFallback")}
                  onClose={close}
                  onAccept={() => {
                    close();
                    accept(rec.id);
                  }}
                  onValue={(value) => {
                    close();
                    const previous = rec.ai?.answer;
                    const unit = previous?.unit;
                    storeAnswer(rec.id, {
                      kind: "value",
                      source: "user",
                      value,
                      ...(unit ? { unit } : {}),
                      text: formatMagicValue(value, unit),
                    });
                  }}
                  onHint={(hint) => {
                    close();
                    ask(rec.id, hint);
                  }}
                  onRecompute={() => {
                    close();
                    ask(rec.id);
                  }}
                  onInsert={() => {
                    close();
                    const calc = rec.calc?.kind === "result" ? rec.calc : null;
                    const text = calc ? `= ${calc.text}` : (rec.ai?.answer?.text ?? "");
                    if (text) replaceLine(rec.id, `${rec.text.trimEnd()} ${text}`);
                  }}
                  onDelete={() => {
                    close();
                    storeAnswer(rec.id, null);
                  }}
                  onApplyFix={(line) => {
                    close();
                    if (!line.trim()) return;
                    // Woday: the correction goes in the click frame; the corrected line is asked again later.
                    storeAnswer(rec.id, null);
                    replaceLine(rec.id, line.trim());
                  }}
                  onDismiss={() => {
                    close();
                    storeAnswer(rec.id, null);
                  }}
                />
              )}
            </Show>
          )}
        </Show>
        <Show when={totalOpen()} keyed>
          {(open) => (
            <Show when={totals().find((total) => total.unit === open.unit)}>
              {(total) => (
                <TotalCard
                  total={total()}
                  anchor={open.anchor}
                  goal={magic() ? magicGoal(magic()?.prompt ?? "") : null}
                  sections={sections(open.unit)}
                  onClose={() => setTotalOpen(null)}
                />
              )}
            </Show>
          )}
        </Show>
        <Show when={sheet()} keyed>
          {(anchor) => (
            <MagicSetupSheet
              anchor={anchor}
              host={options.host}
              current={context.note()?.magic ?? null}
              everywhere={settings().everywhere}
              bot={bot()}
              notice={notice()}
              onClose={() => setSheet(null)}
              onSave={(next: PlannerNoteMagic | null) => {
                setSheet(null);
                const note = context.note();
                if (!note) return;
                void options.notes.apply({ kind: "update", entity: "note", id: note.id, patch: { magic: next } });
              }}
            />
          )}
        </Show>
      </>
    ),
  };
}
