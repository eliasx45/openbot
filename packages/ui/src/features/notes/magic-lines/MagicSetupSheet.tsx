/**
 * Fork (WP-MAGIC): the Magic Lines sheet (Woday docs "Setting it up"): on/off, "What should <bot> do with every
 * line?", the 13 presets (their prompts are editable files), the goal and unit found in the text, Activity
 * (Quiet / Normal / Active) and the bot. Save writes the note's setup through `planner.apply` (undoable);
 * Remove deletes it. An agent's suggested preset prompt waits here for Apply or Dismiss.
 */

import { formatMagicValue } from "@openbot/contracts/planner-magic-calc";
import {
  MAGIC_LEVELS,
  type MagicBot,
  type MagicLevel,
  type MagicPresetId,
  type MagicPresetInfo,
  magicGoal,
  type PlannerNoteMagic,
} from "@openbot/contracts/planner-magic-lines";
import type { AppTextKey } from "@openbot/i18n";
import { createSignal, For, onSettled, Show, untrack } from "solid-js";
import { Button } from "../../../button";
import { Textarea } from "../../../form";
import { AnchoredPopover } from "../../../planner-motion/AnchoredPopover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../select";
import { SwitchField } from "../../../switch";
import { currentText } from "../../../text";
import type { MagicLinesHost } from "./magic-host";

const LEVEL_TEXT: Record<MagicLevel, { name: AppTextKey; description: AppTextKey }> = {
  quiet: { name: "app.magicLines.levelQuiet", description: "app.magicLines.levelQuietDescription" },
  normal: { name: "app.magicLines.levelNormal", description: "app.magicLines.levelNormalDescription" },
  active: { name: "app.magicLines.levelActive", description: "app.magicLines.levelActiveDescription" },
};

const AUTO = "auto";

export function MagicSetupSheet(props: {
  anchor: HTMLElement;
  host: MagicLinesHost;
  current: PlannerNoteMagic | null;
  everywhere: boolean;
  bot: MagicBot | null;
  notice: string;
  onClose: () => void;
  onSave: (next: PlannerNoteMagic | null) => void;
}) {
  const t = currentText().t;
  const start = untrack(() => props.current);
  const [enabled, setEnabled] = createSignal(start?.enabled ?? true);
  const [preset, setPreset] = createSignal<MagicPresetId | "custom">(start?.preset ?? "helper");
  const [prompt, setPrompt] = createSignal(start?.prompt ?? "");
  const [level, setLevel] = createSignal<MagicLevel>(start?.level ?? "normal");
  const [botId, setBotId] = createSignal<string>(start?.botId ?? AUTO);
  const [presets, setPresets] = createSignal<MagicPresetInfo[]>([]);
  onSettled(() => {
    void props.host
      .presets()
      .then((list) => {
        setPresets(list);
        if (!untrack(prompt)) setPrompt(list.find((entry) => entry.id === untrack(preset))?.prompt ?? "");
      })
      .catch(() => undefined);
  });
  const presetInfo = () => presets().find((entry) => entry.id === preset()) ?? null;
  const goal = () => magicGoal(prompt());
  const bots = () => props.host.bots();
  const botLabel = (id: string | null) =>
    !id || id === AUTO
      ? props.bot && !start?.botId
        ? t("app.magicLines.botAutoNamed", { bot: props.bot.name })
        : t("app.magicLines.botAuto")
      : (bots().find((entry) => entry.id === id)?.name ?? id);
  const pick = (entry: MagicPresetInfo) => {
    setPreset(entry.id);
    setPrompt(entry.prompt);
  };
  const save = () =>
    props.onSave({
      enabled: enabled(),
      preset: preset(),
      prompt: prompt().trim(),
      level: level(),
      ...(botId() !== AUTO ? { botId: botId() } : {}),
    });
  const savePresetFile = () => {
    const info = presetInfo();
    if (!info || !prompt().trim()) return;
    void props.host
      .savePreset(info.id, prompt().trim())
      .then(setPresets)
      .catch(() => undefined);
  };
  const decide = (apply: boolean) => {
    const info = presetInfo();
    if (!info) return;
    void props.host
      .decidePreset(info.id, apply)
      .then((list) => {
        setPresets(list);
        if (apply) setPrompt(list.find((entry) => entry.id === info.id)?.prompt ?? prompt());
      })
      .catch(() => undefined);
  };
  return (
    <AnchoredPopover
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      anchor={props.anchor}
      placement="bottom-start"
      size="large"
      label={t("app.magicLines.sheetTitle")}
      class="ml-sheet"
    >
      <div class="ml-sheet-body">
        <SwitchField
          class="ml-sheet-switch"
          checked={enabled()}
          onChange={(on: boolean) => setEnabled(on)}
          label={t("app.magicLines.sheetTitle")}
          description={
            props.everywhere && !start ? t("app.magicLines.everywhereNote") : t("app.magicLines.sheetDescription")
          }
        />
        <label class="ml-sheet-label" for="ml-sheet-prompt">
          {t("app.magicLines.promptLabel", { bot: props.bot?.name ?? t("app.magicLines.botFallback") })}
        </label>
        <Textarea
          id="ml-sheet-prompt"
          class="ml-sheet-prompt"
          rows={4}
          value={prompt()}
          onInput={(event) => {
            setPrompt(event.currentTarget.value);
            if (event.currentTarget.value.trim() === "") setPreset("custom");
          }}
        />
        <Show when={goal()}>
          {(found) => (
            <p class="ml-sheet-goal">
              {t("app.magicLines.goalFound", {
                goal: formatMagicValue(found().value, found().unit),
                unit: found().unit,
              })}
            </p>
          )}
        </Show>
        <fieldset class="ml-presets" aria-label={t("app.magicLines.presets")}>
          <For each={presets()}>
            {(entry) => (
              <Button
                variant="ghost"
                size="xs"
                type="button"
                class="ml-preset"
                data-active={entry.id === preset() ? "true" : "false"}
                title={entry.description}
                onClick={() => pick(entry)}
              >
                {entry.name}
              </Button>
            )}
          </For>
        </fieldset>
        <Show when={presetInfo()?.suggestion}>
          {(suggestion) => (
            <div class="ml-suggestion" role="note">
              <p>
                {t("app.magicLines.presetSuggested", {
                  bot: bots().find((entry) => entry.id === suggestion().agentId)?.name ?? suggestion().agentId,
                })}
              </p>
              <p class="ml-suggestion-text">{suggestion().prompt}</p>
              <div class="ml-editor-actions">
                <Button variant="secondary" size="sm" type="button" onClick={() => decide(false)}>
                  {t("app.magicLines.dismiss")}
                </Button>
                <Button variant="default" size="sm" type="button" onClick={() => decide(true)}>
                  {t("app.magicLines.applySuggestion")}
                </Button>
              </div>
            </div>
          )}
        </Show>
        <Show when={presetInfo() && prompt().trim() !== presetInfo()?.prompt && prompt().trim() !== ""}>
          <Button variant="ghost" size="xs" type="button" class="ml-save-preset" onClick={savePresetFile}>
            {t("app.magicLines.savePreset", { preset: presetInfo()?.name ?? "" })}
          </Button>
        </Show>
        <div class="ml-sheet-row">
          <span class="ml-sheet-label">{t("app.magicLines.activity")}</span>
          <div class="ml-levels">
            <For each={MAGIC_LEVELS}>
              {(entry) => (
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  class="ml-level"
                  data-active={entry === level() ? "true" : "false"}
                  aria-pressed={entry === level() ? "true" : "false"}
                  onClick={() => setLevel(entry)}
                >
                  {t(LEVEL_TEXT[entry].name)}
                </Button>
              )}
            </For>
          </div>
        </div>
        <p class="ml-sheet-hint">{t(LEVEL_TEXT[level()].description)}</p>
        <div class="ml-sheet-row">
          <span class="ml-sheet-label">{t("app.magicLines.engine")}</span>
          <Select<string>
            class="ml-bot-select"
            options={[AUTO, ...bots().map((entry) => entry.id)]}
            value={botId()}
            onChange={(value) => value && setBotId(value)}
            placement="bottom-start"
            itemComponent={(itemProps) => (
              <SelectItem item={itemProps.item}>{botLabel(itemProps.item.rawValue)}</SelectItem>
            )}
          >
            <SelectTrigger size="sm" aria-label={t("app.magicLines.engine")}>
              <SelectValue<string>>{(state) => botLabel(state.selectedOption())}</SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </div>
        <Show when={props.notice}>
          <p class="ml-sheet-hint" role="status">
            {props.notice}
          </p>
        </Show>
        <div class="ml-editor-actions ml-sheet-actions">
          <Show when={start}>
            <Button variant="destructive-ghost" size="sm" type="button" onClick={() => props.onSave(null)}>
              {t("app.magicLines.remove")}
            </Button>
          </Show>
          <span class="ml-spacer" />
          <Button variant="ghost" size="sm" type="button" onClick={props.onClose}>
            {t("app.magicLines.cancel")}
          </Button>
          <Button variant="default" size="sm" type="button" onClick={save} disabled={!prompt().trim()}>
            {t("app.magicLines.save")}
          </Button>
        </div>
      </div>
    </AnchoredPopover>
  );
}
