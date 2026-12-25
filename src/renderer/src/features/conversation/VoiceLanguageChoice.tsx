import { WHISPER_LANGUAGES, type WhisperLanguage } from "@openbot/contracts/ipc";
import { SearchSelect } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createMemo } from "solid-js";
import { defaultPreferredLanguages, VOICE_LANGUAGE_NAME } from "../settings/voice-model-catalog";
import { systemLocales } from "./voice-languages";

export function VoiceLanguageChoice(props: { disabled: boolean; onChoose: (language: WhisperLanguage) => void }) {
  const { t, format } = useText();
  const name = (language: WhisperLanguage) => t(VOICE_LANGUAGE_NAME[language]);
  const options = createMemo((): WhisperLanguage[] => {
    const computerLanguages = defaultPreferredLanguages(systemLocales());
    const collator = new Intl.Collator(format.locale);
    const otherLanguages = WHISPER_LANGUAGES.filter((language) => !computerLanguages.includes(language)).sort(
      (left, right) => collator.compare(name(left), name(right)),
    );
    return [...computerLanguages, ...otherLanguages];
  });
  return (
    <SearchSelect<WhisperLanguage>
      options={options()}
      value={null}
      label={name}
      optionTextValue={(language) => `${name(language)} ${language}`}
      placement="top-end"
      size="sm"
      disabled={props.disabled}
      aria-label={t("composer.voice.languageNotice.action")}
      onChange={props.onChoose}
    >
      <span class="ui-select-value" data-slot="select-value">
        {t("composer.voice.languageNotice.action")}
      </span>
    </SearchSelect>
  );
}
