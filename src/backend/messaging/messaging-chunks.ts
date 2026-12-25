export const FENCE = "```";

export function chunkMarkdown(text: string, limit: number): string[] {
  const reserve = FENCE.length + 1;
  const chunks: string[] = [];
  let current = "";
  let inFence = false;
  const flush = () => {
    if (!current.trim()) return;
    chunks.push(inFence ? `${current}\n${FENCE}` : current);
    current = inFence ? FENCE : "";
  };
  for (const line of text.split("\n")) {
    const pieces = line.length > limit - reserve * 2 ? hardSplit(line, limit - reserve * 2) : [line];
    for (const piece of pieces) {
      const next = current ? `${current}\n${piece}` : piece;
      if (next.length + (inFence ? reserve : 0) > limit) {
        flush();
        current = current ? `${current}\n${piece}` : piece;
      } else current = next;
    }
    if (line.trimStart().startsWith(FENCE)) inFence = !inFence;
  }
  if (current.trim() && current !== FENCE) chunks.push(current);
  return chunks.length ? chunks : [""];
}

function hardSplit(line: string, size: number): string[] {
  if (size <= 1) return line.split("");
  const parts: string[] = [];
  let start = 0;
  let used = 0;
  for (const point of line) {
    if (used + point.length > size) {
      parts.push(line.slice(start, start + used));
      start += used;
      used = 0;
    }
    used += point.length;
  }
  if (used) parts.push(line.slice(start));
  return parts;
}
