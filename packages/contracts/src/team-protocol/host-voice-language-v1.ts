import { AUTOMATIC_VOICE_LANGUAGE, WHISPER_LANGUAGES } from "../ipc-voice";
import { adminRoute, fields, type OptionalRouteCodec, oneOf } from "./admin-wire";
import { hostVoiceModelSnapshot } from "./host-voice-model-v1";

export const HOST_VOICE_LANGUAGE_CAPABILITY = "host-voice-language-v1";

export const HOST_VOICE_LANGUAGE_ROUTES = {
  update: "/v1/admin/host/voice-model/language",
} as const;

export const HOST_VOICE_LANGUAGE_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [
    HOST_VOICE_LANGUAGE_ROUTES.update,
    adminRoute(fields({ language: oneOf(AUTOMATIC_VOICE_LANGUAGE, ...WHISPER_LANGUAGES) }), hostVoiceModelSnapshot),
  ],
]);
