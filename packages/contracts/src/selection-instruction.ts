import { serializeAttachmentReference } from "./attachment-references";
import { limitedQuoteText, serializeChatTagReference } from "./chat-tag-references";
import type { VideoCommentFrame } from "./video-comments";

export const SELECTION_ACTION_INSTRUCTIONS = {
  Explain: "Explain this selected text.",
  Improve: "Improve this selected text.",
  Shorten: "Shorten this selected text.",
  Tone: "Change the tone of this selected text.",
  Grammar: "Fix the grammar in this selected text.",
} as const;

export type SelectionAction = keyof typeof SELECTION_ACTION_INSTRUCTIONS;

export interface SelectionInstruction {
  instruction: string;
  quote: string;
}

export function serializeSelectionInstruction(instruction: string, quote: string): string {
  const normalizedInstruction = instruction.trim();
  const normalizedQuote = quote.replace(/\r\n?/gu, "\n").trim();
  const quoted = normalizedQuote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `${normalizedInstruction}\n\n${quoted}`;
}

export function serializeFileSelectionInstruction(instruction: string, quote: string, quoteId: string): string {
  return `${serializeChatTagReference("quote", limitedQuoteText(quote.trim()), quoteId)}\n\n${instruction.trim()}`;
}

/**
 * Fork: a note about selected text that waits in the composer. `quoteId` is the message id, or the
 * file quote id of a file passage. `quote` is the selected text, limited as a quote tag keeps it.
 */
export interface SelectionNote {
  id: string;
  quoteId: string;
  quote: string;
  note: string;
  /**
   * Fork (docs/fork/FEATURES.md, "video-comments"): a comment on a video frame. `quote` is then
   * "name @ timecode (frame N)" and `quoteId` the video's file quote id; the note may be empty when
   * the frame has a drawing.
   */
  video?: VideoCommentFrame | undefined;
}

/** Fork (video-comments): the annotated frame that goes with a video comment, as a draft attachment. */
export interface SelectionNoteImage {
  attachmentId: string;
  name: string;
}

/**
 * Fork: the message that the composer sends with its notes. Each note is a quote tag, the same marker
 * that Quote puts in the composer, and then the note. The provider reads each tag as a block quote.
 * A video comment's annotated frame follows its note as an attachment reference. The text that the
 * user typed comes last.
 */
export function serializeSelectionNotes(
  notes: readonly SelectionNote[],
  text: string,
  images?: ReadonlyMap<string, SelectionNoteImage>,
): string {
  const parts = notes.map((item) => {
    const image = images?.get(item.id);
    return [
      serializeChatTagReference("quote", limitedQuoteText(item.quote.trim()), item.quoteId),
      item.note.trim(),
      image ? serializeAttachmentReference(image.name, image.attachmentId) : "",
    ]
      .filter(Boolean)
      .join("\n\n");
  });
  if (text.trim()) parts.push(text.trim());
  return parts.join("\n\n");
}

export function parseSelectionInstruction(body: string): SelectionInstruction | null {
  const separator = body.lastIndexOf("\n\n>");
  if (separator <= 0) return null;
  const instruction = body.slice(0, separator).trim();
  const quoteLines = body.slice(separator + 2).split("\n");
  if (!instruction || quoteLines.length === 0 || quoteLines.some((line) => !/^>(?: |$)/u.test(line))) return null;
  const quote = quoteLines
    .map((line) => line.replace(/^> ?/u, ""))
    .join("\n")
    .trim();
  return quote ? { instruction, quote } : null;
}
