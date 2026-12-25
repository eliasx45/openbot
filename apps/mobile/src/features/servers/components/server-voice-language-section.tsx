import {
  AUTOMATIC_VOICE_LANGUAGE,
  type HostVoiceModel,
  modelLanguage,
  VOICE_MODELS,
  type VoiceLanguage,
  WHISPER_LANGUAGES,
} from "@openbot/contracts/ipc";
import { Typography } from "heroui-native";
import { useUniwind } from "uniwind";
import { localeName } from "@/features/chat/model/language-names";
import { SettingsRow, SettingsSection } from "@/features/settings/components/settings-content";
import { SettingsPicker } from "@/features/settings/components/settings-controls";
import type { SettingsPickerProps } from "@/features/settings/components/settings-controls.types";
import { useText } from "@/shared/lib/text";

export function ServerVoiceLanguageSection({
  snapshot,
  disabled,
  onChoose,
}: {
  snapshot: HostVoiceModel;
  disabled: boolean;
  onChoose: (language: VoiceLanguage) => void;
}) {
  const { theme } = useUniwind();
  const { t } = useText();
  const model = VOICE_MODELS.find((candidate) => candidate.id === snapshot.modelId);
  if (!model?.supportsLanguage || !snapshot.language) return null;
  const chosen = modelLanguage(model, snapshot.language);
  const named = (model.languages ?? WHISPER_LANGUAGES)
    .map((value) => ({ value, label: localeName(value, t) ?? value }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const options: SettingsPickerProps<VoiceLanguage>["options"] = model.languages
    ? named
    : [{ value: AUTOMATIC_VOICE_LANGUAGE, label: t("mobile.settings.dictation.automatic") }, ...named];
  return (
    <SettingsSection
      footer={t(
        model.languages
          ? "mobile.server.settings.voiceLanguageModelOnly"
          : "mobile.server.settings.voiceLanguageAutomatic",
      )}
    >
      <SettingsRow
        trailing={
          <SettingsPicker<VoiceLanguage>
            value={chosen}
            options={options}
            enabled={!disabled}
            dark={theme === "dark"}
            label={t("mobile.settings.language.title")}
            onChange={(language) => {
              if (language !== chosen) onChoose(language);
            }}
          />
        }
      >
        <Typography.Paragraph>{t("mobile.settings.language.title")}</Typography.Paragraph>
      </SettingsRow>
    </SettingsSection>
  );
}
