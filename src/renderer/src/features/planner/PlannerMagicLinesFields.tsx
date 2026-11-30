// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): Settings › General › Planner › Magic Lines:
// "Magic Lines everywhere" (the Helper in every note without its own setup), the default bot, and the cost guard
// (AI calls per note per day). A note's own setup always wins.

import { DEFAULT_MAGIC_LINES_SETTINGS, type MagicLinesSettings } from "@openbot/contracts/planner-magic-lines";
import {
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SwitchField,
} from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, onSettled } from "solid-js";
import { useAgents } from "../agents/agents-context";

const AUTO = "auto";

export function PlannerMagicLinesFields() {
  const { t } = useText();
  const { agentList } = useAgents();
  const [settings, setSettings] = createSignal<MagicLinesSettings>(DEFAULT_MAGIC_LINES_SETTINGS);
  onSettled(() => {
    void window.openbot?.magicLines
      ?.settings()
      .then(setSettings)
      .catch(() => undefined);
  });
  const save = (next: MagicLinesSettings) => {
    setSettings(next);
    void window.openbot.magicLines
      .setSettings(next)
      .then(setSettings)
      .catch(() => undefined);
  };
  const botName = (id: string | null) =>
    !id || id === AUTO ? t("settings.magicLines.botAuto") : (agentList().find((agent) => agent.id === id)?.name ?? id);
  return (
    <>
      <SwitchField
        data-settings-row="settings.magicLines.everywhere"
        checked={settings().everywhere}
        onChange={(everywhere: boolean) => save({ ...settings(), everywhere })}
        label={t("settings.magicLines.everywhere")}
        description={t("settings.magicLines.everywhereDescription")}
      />
      <Item data-settings-row="settings.magicLines.bot">
        <ItemContent>
          <ItemTitle>{t("settings.magicLines.bot")}</ItemTitle>
          <ItemDescription>{t("settings.magicLines.botDescription")}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Select<string>
            options={[AUTO, ...agentList().map((agent) => agent.id)]}
            value={settings().defaultBotId ?? AUTO}
            onChange={(value) => {
              if (!value) return;
              const { defaultBotId: _previous, ...rest } = settings();
              save(value === AUTO ? rest : { ...rest, defaultBotId: value });
            }}
            placement="bottom-end"
            itemComponent={(itemProps) => (
              <SelectItem item={itemProps.item}>{botName(itemProps.item.rawValue)}</SelectItem>
            )}
          >
            <SelectTrigger size="sm" aria-label={t("settings.magicLines.bot")}>
              <SelectValue<string>>{(state) => botName(state.selectedOption())}</SelectValue>
            </SelectTrigger>
            <SelectContent />
          </Select>
        </ItemActions>
      </Item>
      <Item data-settings-row="settings.magicLines.budget">
        <ItemContent>
          <ItemTitle>{t("settings.magicLines.budget")}</ItemTitle>
          <ItemDescription>{t("settings.magicLines.budgetDescription")}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Input
            type="number"
            min="0"
            max="5000"
            aria-label={t("settings.magicLines.budget")}
            value={String(settings().callsPerNoteDay)}
            onChange={(event) => {
              const calls = Number(event.currentTarget.value);
              if (Number.isInteger(calls) && calls >= 0 && calls <= 5_000)
                save({ ...settings(), callsPerNoteDay: calls });
            }}
          />
        </ItemActions>
      </Item>
    </>
  );
}
