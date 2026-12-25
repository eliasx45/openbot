import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";

export interface SpeechPort {
  selectionSpeech: OpenBotDesktopApi["selectionSpeech"];
  voice: Pick<
    OpenBotDesktopApi["voice"],
    | "getSpeechSettings"
    | "getGeminiLiveStatus"
    | "setSpeechSettings"
    | "getSpeechModelStatus"
    | "getModelStatuses"
    | "downloadSpeechModel"
    | "onSpeechModelStatus"
    | "onModelStatus"
    | "speak"
    | "warmSpeech"
    | "prepareAgent"
    | "keepRecording"
    | "getServer"
    | "onServerSettings"
  >;
  agent: Pick<OpenBotDesktopApi["agent"], "readConversationPage" | "listQueue" | "discardDraftAttachment">;
}

export function speechPort(): SpeechPort {
  return window.openbot;
}
