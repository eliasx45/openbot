import { currentText } from "@openbot/ui/text";
import { defaultPreferredLanguages } from "../settings/voice-model-catalog";

const STORAGE_KEY = "openbot:voice-language-notice";
const OTHER_LANGUAGE_STORAGE_KEY = "openbot:voice-language-notice:other-language";

function computerSpeaksOtherLanguage(): boolean {
  return defaultPreferredLanguages([currentText().format.locale, ...navigator.languages]).some(
    (language) => language !== "en",
  );
}

function noticeKey() {
  return computerSpeaksOtherLanguage() ? OTHER_LANGUAGE_STORAGE_KEY : STORAGE_KEY;
}

export function voiceLanguageNoticeShown(): boolean {
  try {
    return window.localStorage.getItem(noticeKey()) !== null;
  } catch {
    return true;
  }
}

export function markVoiceLanguageNoticeShown(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, "shown");
    window.localStorage.setItem(noticeKey(), "shown");
  } catch {}
}

export function forgetVoiceLanguageNotice(): void {
  try {
    window.localStorage.removeItem(noticeKey());
  } catch {}
}
