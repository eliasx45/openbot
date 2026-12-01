import { Item, ItemContent, SliderField } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { useChatBackdrop } from "../../chat-backdrop-preference";
import {
  BACKDROP_BRIGHTNESS_MAX,
  BACKDROP_BRIGHTNESS_MIN,
  useBackdropBrightnessChoice,
} from "../../fork-backdrop-brightness";

/** Fork: the row under Backdrop, shown while a backdrop is chosen. */
export function BackdropBrightnessSetting() {
  const { t, format } = useText();
  const choice = useChatBackdrop();
  const brightness = useBackdropBrightnessChoice();
  return (
    <Show when={choice() !== null}>
      <Item data-settings-row="settings.chatBackdrop.brightness.title" class="settings-modal-row">
        <ItemContent>
          <SliderField
            label={t("settings.chatBackdrop.brightness.title")}
            description={t("settings.chatBackdrop.brightness.description")}
            value={brightness.brightness()}
            minValue={BACKDROP_BRIGHTNESS_MIN}
            maxValue={BACKDROP_BRIGHTNESS_MAX}
            formatValue={(value) => format.percent(value / 100)}
            onChange={brightness.change}
            onChangeEnd={brightness.changeEnd}
          />
        </ItemContent>
      </Item>
    </Show>
  );
}
