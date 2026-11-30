import type { AgentTurnCompletedEvent } from "@openbot/contracts/ipc";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cuelume", () => ({ play: vi.fn(), unlock: vi.fn(async () => undefined) }));

class FakeAudioContext {
  static made = 0;
  state = "running";
  currentTime = 0;
  destination = {};
  constructor() {
    FakeAudioContext.made += 1;
  }
  resume = async () => undefined;
  createOscillator() {
    return {
      type: "sine",
      frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
      addEventListener: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
  }
  createGain() {
    return {
      gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }
}

const completed: AgentTurnCompletedEvent = {
  type: "turn-completed",
  agentId: "a1",
  threadId: "main",
  turnId: "t1",
  status: "completed",
};

async function load() {
  vi.resetModules();
  const startup = await import("@openbot/ui/startup-settled");
  const sound = await import("./completion-sound");
  return { startup, sound };
}

describe("the completion sound at start-up", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeAudioContext.made = 0;
    vi.stubGlobal("AudioContext", FakeAudioContext);
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens the audio device only after the first chat has settled", async () => {
    const { startup, sound } = await load();
    startup.markStartupPending();
    sound.prepareCompletionSound();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(FakeAudioContext.made).toBe(0);

    startup.settleStartup();
    await vi.runAllTimersAsync();
    expect(FakeAudioContext.made).toBe(1);
  });

  it("still plays on a completion that lands before start-up settles", async () => {
    const { startup, sound } = await load();
    startup.markStartupPending();
    sound.prepareCompletionSound();
    sound.playCompletionSoundForAgentEvent(completed, [{ id: "a1", notifications: true }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeAudioContext.made).toBe(1);

    startup.settleStartup();
    await vi.runAllTimersAsync();
    expect(FakeAudioContext.made).toBe(1);
  });
});
