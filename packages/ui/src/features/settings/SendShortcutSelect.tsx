import {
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
} from "@openbot/ui";
import type { JSX } from "@solidjs/web";
import { useText } from "../../text";
import {
  SEND_SHORTCUT_MODES,
  type SendShortcutMode,
  type ShortcutPlatform,
  sendShortcutLabel,
} from "../conversation/send-shortcut";

const choices = [...SEND_SHORTCUT_MODES];
const titleKey = "settings.sendShortcut.title";

export interface SendShortcutSelectProps {
  devicePlatform: ShortcutPlatform;
  value: SendShortcutMode;
  disabled?: boolean;
  mount?: HTMLElement | undefined;
  onChange(mode: SendShortcutMode): void;
}

export function SendShortcutSelect(props: SendShortcutSelectProps): JSX.Element {
  const { t } = useText();
  const label = (mode: SendShortcutMode) => t(sendShortcutLabel(mode, props.devicePlatform));
  const select = (mode: SendShortcutMode | null) => {
    if (mode && mode !== props.value) props.onChange(mode);
  };
  return (
    <Select<SendShortcutMode>
      options={choices}
      value={props.value}
      optionTextValue={label}
      onChange={select}
      disabled={props.disabled ?? false}
      placement="bottom-end"
      class="settings-modal-select"
      itemComponent={(entry) => <SelectItem item={entry.item}>{label(entry.item.rawValue)}</SelectItem>}
    >
      <SelectTrigger aria-label={t(titleKey)} size="sm">
        <SelectValue<SendShortcutMode>>{(selection) => label(selection.selectedOption())}</SelectValue>
      </SelectTrigger>
      <SelectContent mount={props.mount} />
    </Select>
  );
}

export function SendShortcutRow(props: SendShortcutSelectProps & { rowKey?: string }) {
  const { t } = useText();
  return (
    <Item class="settings-modal-row" data-settings-row={props.rowKey}>
      <ItemContent>
        <ItemTitle>{t(titleKey)}</ItemTitle>
        <ItemDescription>{t("settings.sendShortcut.description")}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <SendShortcutSelect
          value={props.value}
          onChange={(mode) => props.onChange(mode)}
          devicePlatform={props.devicePlatform}
          mount={props.mount}
          disabled={props.disabled ?? false}
        />
      </ItemActions>
    </Item>
  );
}
