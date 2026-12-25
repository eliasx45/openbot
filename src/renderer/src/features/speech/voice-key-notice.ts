import type { VoiceModelStatus } from "@openbot/contracts/ipc";
import { type AppTextKey, matchingSourceKeys } from "@openbot/i18n";
import { toast } from "@openbot/ui";
import { currentText } from "@openbot/ui/text";
import { normalizeMessage } from "@openbot/user-errors/reference";
import { speechPort } from "./speech-port";

type VoiceKeySetting = "voice.read-replies" | "voice.dictation";

const TOAST_IDS = {
  "voice.read-replies": "speech-key-missing",
  "voice.dictation": "dictation-key-missing",
} as const satisfies Record<VoiceKeySetting, string>;

const TITLES = {
  "voice.read-replies": "composer.voice.readFailed",
  "voice.dictation": "composer.voice.dictationFailed",
} as const satisfies Record<VoiceKeySetting, AppTextKey>;

const listeners = new Map<VoiceKeySetting, () => void>();
let openVoiceSetting: ((setting: VoiceKeySetting) => void) | undefined;

export function setVoiceSettingOpener(open: ((setting: VoiceKeySetting) => void) | undefined): void {
  openVoiceSetting = open;
}

export function voiceKeyMissing(error: unknown): boolean {
  return matchingSourceKeys(normalizeMessage(error)).includes("error.voice.cloud.keyRequired");
}

export function showReplyKeyNotice(error: unknown): void {
  const missing = normalizeMessage(error);
  show("voice.read-replies", missing);
  const voice = speechPort().voice;
  closeOn("voice.read-replies", [
    voice.onSpeechModelStatus((status) => {
      if (status.message !== missing) closeVoiceKeyNotice("voice.read-replies");
    }),
    voice.onServerSettings((server) => {
      if (server?.routes.speech) closeVoiceKeyNotice("voice.read-replies");
    }),
  ]);
}

export function showDictationKeyNotice({ modelId, message }: VoiceModelStatus): void {
  show("voice.dictation", message);
  const voice = speechPort().voice;
  closeOn("voice.dictation", [
    voice.onModelStatus((status) => {
      if (status.modelId === modelId && status.phase === "ready") closeVoiceKeyNotice("voice.dictation");
    }),
    voice.onServerSettings((server) => {
      if (server?.routes.dictation) closeVoiceKeyNotice("voice.dictation");
    }),
  ]);
}

export function closeVoiceKeyNotice(setting: VoiceKeySetting): void {
  const stopListening = listeners.get(setting);
  if (!stopListening) return;
  stopListening();
  toast.dismiss(TOAST_IDS[setting]);
}

function show(setting: VoiceKeySetting, message: string | null): void {
  const { t, errorMessage } = currentText();
  const title = t(TITLES[setting]);
  toast.error(title, {
    id: TOAST_IDS[setting],
    description: errorMessage(message, title),
    duration: Number.POSITIVE_INFINITY,
    ...(openVoiceSetting
      ? { action: { label: t("conversation.voice.openSettings"), onClick: () => openVoiceSetting?.(setting) } }
      : {}),
    report: { operation: "voice", source: "system", cause_code: "unknown" },
  });
}

function closeOn(setting: VoiceKeySetting, stops: readonly (() => void)[]): void {
  listeners.get(setting)?.();
  listeners.set(setting, () => {
    listeners.delete(setting);
    for (const stop of stops) stop();
  });
}
