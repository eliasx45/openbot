declare global {
  interface Window {
    openbotVoicePulse?: () => void;
  }
}

export function reportReplyAudio(samples: Float32Array): void {
  if (!window.openbotVoicePulse) return;
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  // -48 dBFS. Use the raw reply signal, before the visual meter's smoothing.
  if (energy > samples.length * 10 ** (-48 / 10)) window.openbotVoicePulse();
}
