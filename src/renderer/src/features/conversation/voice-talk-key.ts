import {
  defaultTalkKey,
  type KeyLayout,
  parseTalkKey,
  sameTalkKey,
  serializeTalkKey,
  type TalkKey,
  type TalkKeyBinding,
  type TalkKeyPlatform,
} from "@openbot/ui/features/conversation/talk-key";
import { createSignal } from "solid-js";
import { createShortcutPreference, currentDevicePlatform } from "../../send-shortcut-preference";

const preference = createShortcutPreference(
  "openbot:voice-talk-key",
  parseTalkKey,
  (key) => (key === null ? null : serializeTalkKey(key)),
  import.meta.hot,
);
const [keyLayout, setKeyLayout] = createSignal<KeyLayout | undefined>(undefined);
let layoutAsked = false;

function askKeyLayout(): void {
  if (layoutAsked || !("keyboard" in navigator)) return;
  layoutAsked = true;
  const keyboard = navigator.keyboard;
  if (typeof keyboard !== "object" || keyboard === null || !("getLayoutMap" in keyboard)) return;
  const getLayoutMap = keyboard.getLayoutMap;
  if (typeof getLayoutMap !== "function") return;
  Promise.resolve(getLayoutMap.call(keyboard))
    .then((map: unknown) => {
      if (typeof map !== "object" || map === null || !("get" in map)) return;
      const get = map.get;
      if (typeof get !== "function") return;
      setKeyLayout(() => (code: string) => {
        const character = get.call(map, code);
        return typeof character === "string" && character.length > 0 ? character : undefined;
      });
    })
    .catch(() => undefined);
}

export function useVoiceTalkKey(appPlatform?: () => TalkKeyPlatform | undefined): () => TalkKeyBinding {
  askKeyLayout();
  return () => {
    const platform = appPlatform?.() ?? currentDevicePlatform();
    return { key: preference.mode() ?? defaultTalkKey(platform), platform, layout: keyLayout() };
  };
}

export function setVoiceTalkKey(key: TalkKey | null, platform: TalkKeyPlatform): void {
  const saved = key && !sameTalkKey(key, defaultTalkKey(platform)) ? key : null;
  preference.save(saved);
}
