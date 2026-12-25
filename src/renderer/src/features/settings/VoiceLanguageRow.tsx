import {
  AUTOMATIC_VOICE_LANGUAGE,
  type VoiceLanguage,
  WHISPER_LANGUAGES,
  type WhisperLanguage,
} from "@openbot/contracts/ipc";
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
import { useText } from "@openbot/ui/text";
import { createMemo, Show } from "solid-js";
import { VOICE_LANGUAGE_NAME } from "./voice-model-catalog";

interface VoiceLanguageRowProps {
  value: VoiceLanguage | null;
  languages: readonly WhisperLanguage[] | undefined;
  description: string;
  disabled: boolean;
  mount: HTMLElement | undefined;
  onChoose: (language: VoiceLanguage) => void;
}

function flagFor(language: VoiceLanguage): string {
  if (language === AUTOMATIC_VOICE_LANGUAGE) return "🌐";
  try {
    const region = new Intl.Locale(language === "jw" ? "jv" : language).maximize().region;
    if (region && /^[A-Z]{2}$/u.test(region))
      return String.fromCodePoint(...[...region].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
  } catch {}
  return "🌐";
}

export function VoiceLanguageRow(props: VoiceLanguageRowProps) {
  const { t, format } = useText();
  const languageName = (language: VoiceLanguage) =>
    language === AUTOMATIC_VOICE_LANGUAGE ? t("settings.voice.language.automatic") : t(VOICE_LANGUAGE_NAME[language]);
  const languageOptions = createMemo((): VoiceLanguage[] => {
    const collator = new Intl.Collator(format.locale);
    const own = props.languages;
    const languages = own ?? WHISPER_LANGUAGES;
    const names = new Map(languages.map((language) => [language, languageName(language)]));
    const sorted = [...languages].sort((left, right) =>
      collator.compare(names.get(left) ?? left, names.get(right) ?? right),
    );
    return own ? sorted : [AUTOMATIC_VOICE_LANGUAGE, ...sorted];
  });
  const LanguageLabel = (labelProps: { language: VoiceLanguage | undefined }) => (
    <Show when={labelProps.language}>
      {(language) => (
        <>
          <span aria-hidden="true">{flagFor(language())}</span> {languageName(language())}
        </>
      )}
    </Show>
  );

  return (
    <Item data-settings-row="settings.voice.language.section" class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{t("settings.voice.language.section")}</ItemTitle>
        <ItemDescription>{props.description}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select<VoiceLanguage>
          class="settings-modal-select"
          options={languageOptions()}
          value={props.value}
          onChange={(next) => next && next !== props.value && props.onChoose(next)}
          disabled={props.disabled}
          placement="bottom-end"
          itemComponent={(selectProps) => (
            <SelectItem item={selectProps.item}>
              <LanguageLabel language={selectProps.item.rawValue} />
            </SelectItem>
          )}
        >
          <SelectTrigger size="sm" aria-label={t("settings.voice.language.section")}>
            <SelectValue<VoiceLanguage>>{(state) => <LanguageLabel language={state.selectedOption()} />}</SelectValue>
          </SelectTrigger>
          <SelectContent mount={props.mount} />
        </Select>
      </ItemActions>
    </Item>
  );
}
