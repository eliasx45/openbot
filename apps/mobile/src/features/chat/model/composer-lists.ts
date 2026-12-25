import { type MarkdownListEdit, markdownListLineBreak } from "@openbot/contracts/markdown-lists";
import { editMentionDraft, mentionDraft } from "./chat-mentions";

export function markdownListReturn(previous: string, next: string, caret: number): MarkdownListEdit | null {
  if (caret < 0 || next !== `${previous.slice(0, caret)}\n${previous.slice(caret)}`) return null;
  return markdownListLineBreak(previous, caret);
}

export function applyMarkdownListEdit(source: string, previous: string, caret: number, edit: MarkdownListEdit): string {
  const { mentions } = mentionDraft(source);
  if (!mentions.length) return edit.text;
  const changes = edit.replacements ?? [];
  if (!changes.length) return editMentionDraft(source, edit.text);

  const newline = previous.indexOf("\n", caret);
  const end = edit.caret > caret ? caret : newline < 0 ? previous.length : newline;
  const start = Math.min(caret, edit.caret);
  let shift = edit.caret - end;
  let index = 0;
  let copied = 0;
  let result = "";
  for (const mention of mentions) {
    if (mention.start < end && mention.end > start) continue;
    while (index < changes.length) {
      const change = changes[index];
      if (!change || change.end > mention.start) break;
      shift += change.text.length - (change.end - change.start);
      index += 1;
    }
    const offset = mention.end <= start ? 0 : shift;
    const left = mention.start + offset;
    const right = mention.end + offset;
    if (edit.text.slice(left, right) !== previous.slice(mention.start, mention.end)) continue;
    result += edit.text.slice(copied, left) + mention.wire;
    copied = right;
  }
  return result + edit.text.slice(copied);
}
