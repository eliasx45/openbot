import {
  AUTOMATIC_VOICE_LANGUAGE,
  type HostAdminDesktopApi,
  type HostVoiceModel,
  type HostVoiceModelChange,
  LOCAL_VOICE_MODEL_IDS,
} from "@openbot/contracts/ipc";

export function createMockHostVoiceModel(): Pick<
  HostAdminDesktopApi,
  "getVoiceModel" | "changeVoiceModel" | "setVoiceLanguage"
> {
  const state: HostVoiceModel = {
    modelId: "parakeet-tdt-0.6b-v3",
    language: AUTOMATIC_VOICE_LANGUAGE,
    models: LOCAL_VOICE_MODEL_IDS.map((modelId) => ({ modelId, phase: "missing", progress: null, message: null })),
  };
  const snapshot = (): HostVoiceModel => ({
    ...state,
    models: state.models.map((model) => ({ ...model })),
  });
  const apply = ({ action, modelId }: HostVoiceModelChange) => {
    if (action === "select") {
      state.modelId = modelId;
      return;
    }
    const model = state.models.find((entry) => entry.modelId === modelId);
    if (!model) return;
    model.phase = action === "download" ? "ready" : "missing";
    model.progress = action === "download" ? 100 : null;
  };
  return {
    getVoiceModel: async () => snapshot(),
    changeVoiceModel: async (change) => {
      apply(change);
      return snapshot();
    },
    setVoiceLanguage: async ({ language }) => {
      state.language = language;
      return snapshot();
    },
  };
}
