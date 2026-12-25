const FIRST_RETRY_DELAYS_MS = [1_000, 3_000, 5_000, 10_000, 20_000, 30_000, 60_000, 60_000, 120_000];
const LATER_RETRY_DELAYS_MS = Array.from({ length: 11 }, () => 300_000);
const STOP_RETRY_DELAYS_MS = [...FIRST_RETRY_DELAYS_MS, ...LATER_RETRY_DELAYS_MS];

export async function stopLiveCall(
  stop: () => Promise<string | undefined>,
  keepWords: (words: string) => void,
): Promise<void> {
  for (const delay of [...STOP_RETRY_DELAYS_MS, null]) {
    let words: string | undefined;
    try {
      words = await stop();
    } catch {
      if (delay === null) return;
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }
    if (words) keepWords(words);
    return;
  }
}
