import type { VoiceTalkMode } from "@openbot/ui/features/conversation/VoicePill";
import { createEffect, createSignal } from "solid-js";
import { createModePreference } from "../../send-shortcut-preference";

const talk = createModePreference<VoiceTalkMode>("openbot:voice-talk-mode", (stored) =>
  stored === "open" ? "open" : "push",
);

const useVoiceTalkMode = () => talk.mode;
const setVoiceTalkMode = talk.save;

interface TalkEvents {
  modeChanged(push: boolean): void;
  pressed(): void;
  released(cancelled: boolean, durationMs: number): void;
}

export function createTalkControl(events: TalkEvents) {
  const [talking, setTalking] = createSignal(false);
  let mode: VoiceTalkMode = "open";
  let pressedAt: number | undefined;

  function setTalkMode(next: VoiceTalkMode) {
    if (mode === next) return;
    mode = next;
    pressedAt = undefined;
    setTalking(false);
    events.modeChanged(mode === "push");
  }

  function startTalking() {
    if (mode === "open" || pressedAt !== undefined) return;
    pressedAt = performance.now();
    setTalking(true);
    events.pressed();
  }

  function release(cancelled: boolean) {
    if (pressedAt === undefined) return;
    const duration = performance.now() - pressedAt;
    pressedAt = undefined;
    setTalking(false);
    events.released(cancelled, duration);
  }

  return {
    push: () => mode === "push",
    holding: () => pressedAt !== undefined,
    actions: {
      talking,
      setTalkMode,
      startTalking,
      stopTalking: () => release(false),
      cancelTalking: () => release(true),
    },
  };
}

interface TalkSession {
  talking(): boolean;
  setTalkMode(mode: VoiceTalkMode): void;
  startTalking(): void;
  stopTalking(): void;
  cancelTalking(): void;
}

export function useVoiceControls(session: TalkSession) {
  const mode = useVoiceTalkMode();
  createEffect(mode, session.setTalkMode);
  return {
    get talkMode() {
      return mode();
    },
    get talking() {
      return session.talking();
    },
    onTalkModeChange: setVoiceTalkMode,
    onTalkStart: session.startTalking,
    onTalkEnd: session.stopTalking,
    onTalkCancel: session.cancelTalking,
  };
}
