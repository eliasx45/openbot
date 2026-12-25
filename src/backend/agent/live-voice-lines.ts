const PROMPT_CALL_LIMIT = 4_000;
const PROMPT_LINE_LIMIT = 1_000;

export interface LiveVoiceLine {
  readonly role: "user" | "assistant";
  readonly text: string;
}

const promptLine = ({ role, text }: LiveVoiceLine) => `${role === "user" ? "User" : "Voice assistant"}: ${text}`;

export const fitsPromptLine = (line: LiveVoiceLine) => promptLine(line).length <= PROMPT_LINE_LIMIT;

export function promptCallLines(heard: readonly LiveVoiceLine[]): string[] {
  const lines: string[] = [];
  let length = 0;
  for (const line of heard.toReversed()) {
    const entry = promptLine(line);
    const clipped = fitsPromptLine(line) ? entry : `${entry.slice(0, PROMPT_LINE_LIMIT - 1)}…`;
    length += clipped.length + 1;
    if (length > PROMPT_CALL_LIMIT && lines.length > 0) break;
    lines.unshift(clipped);
  }
  return lines;
}
