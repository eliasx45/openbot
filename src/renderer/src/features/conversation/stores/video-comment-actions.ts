import { fileQuoteId } from "@openbot/contracts/chat-tag-references";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { DraftAttachment } from "@openbot/contracts/ipc";
import {
  type SelectionNote,
  type SelectionNoteImage,
  serializeSelectionNotes,
} from "@openbot/contracts/selection-instruction";
import { videoCommentHasContent, videoCommentImageName, videoCommentQuote } from "@openbot/contracts/video-comments";
import {
  deleteVideoCommentFrames,
  pruneVideoCommentFrames,
  videoCommentPng,
} from "@openbot/ui/features/conversation/video-review/video-comment-frames";
import type {
  VideoReviewApi,
  VideoReviewInput,
} from "@openbot/ui/features/conversation/video-review/video-review-context";
import { EMPTY_DRAFT } from "../composer-draft";
import { composerDraftKey } from "../conversation-keys";
import type { ComposerDraft, ConversationTarget } from "../conversation-types";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): video frame comments in the chat's comment pile (the
 * composer draft's selection notes, entry 35). Adding one sends nothing; the composer's Send attaches each
 * comment's annotated frame (kept in IndexedDB) and sends every note in one message.
 */

type Drafts = Record<string, ComposerDraft>;

export interface VideoCommentDeps {
  channel: boolean;
  drafts: () => Drafts;
  currentTarget: () => ConversationTarget | undefined;
  currentDraft: () => ComposerDraft;
  setDrafts: (update: (current: Drafts) => Drafts) => void;
  currentEditingDeliveryId: () => string | null;
}

/** The pile entry of a video comment. */
function videoCommentNote(id: string, input: VideoReviewInput): SelectionNote {
  return {
    id,
    quoteId: fileQuoteId({ source: "attachment", attachmentId: input.video.attachmentId, name: input.video.name }),
    quote: videoCommentQuote(input.video),
    note: input.note.trim(),
    video: input.video,
  };
}

export function createVideoCommentActions(deps: VideoCommentDeps): VideoReviewApi {
  const available = () => !deps.channel && Boolean(deps.currentTarget()) && !deps.currentEditingDeliveryId();

  function update(target: ConversationTarget, change: (notes: readonly SelectionNote[]) => SelectionNote[]) {
    const key = composerDraftKey(target);
    deps.setDrafts((current) => {
      const { selectionNotes, ...draft } = current[key] ?? EMPTY_DRAFT;
      const notes = change(selectionNotes ?? []);
      return { ...current, [key]: notes.length > 0 ? { ...draft, selectionNotes: notes } : draft };
    });
  }

  const fits = (notes: readonly SelectionNote[]) =>
    serializeSelectionNotes(notes, deps.currentDraft().text).length <= INPUT_LIMITS.messageText;

  scheduleFramePrune(() => deps.drafts());

  return {
    available,
    comments(attachmentId) {
      return (deps.currentDraft().selectionNotes ?? []).flatMap((note) =>
        note.video?.attachmentId === attachmentId ? [{ id: note.id, note: note.note, video: note.video }] : [],
      );
    },
    add(input) {
      const target = deps.currentTarget();
      if (!target || !available() || !videoCommentHasContent(input.note, input.video)) return null;
      const note = videoCommentNote(crypto.randomUUID(), input);
      const notes = [...(deps.currentDraft().selectionNotes ?? []), note];
      if (!fits(notes)) return null;
      update(target, () => notes);
      return note.id;
    },
    update(id, input) {
      const target = deps.currentTarget();
      if (!target || !videoCommentHasContent(input.note, input.video)) return false;
      const notes = (deps.currentDraft().selectionNotes ?? []).map((note) =>
        note.id === id ? videoCommentNote(id, input) : note,
      );
      if (!notes.some((note) => note.id === id) || !fits(notes)) return false;
      update(target, () => notes);
      return true;
    },
    remove(id) {
      const target = deps.currentTarget();
      if (target) update(target, (notes) => notes.filter((note) => note.id !== id));
      deleteVideoCommentFrames([id]);
    },
  };
}

let pruneScheduled = false;

/** Once per run, a while after start: drops stored frames of comments that wait nowhere any more. */
function scheduleFramePrune(drafts: () => Drafts): void {
  if (pruneScheduled || typeof window === "undefined") return;
  pruneScheduled = true;
  window.setTimeout(() => {
    const keep = new Set(
      Object.values(drafts()).flatMap((draft) => (draft.selectionNotes ?? []).map((note) => note.id)),
    );
    void pruneVideoCommentFrames(keep);
  }, 20_000);
}

/** The draft attachments made for video comment frames: an edit of a failed send leaves them out. */
const frameAttachmentIds = new Set<string>();

export function isVideoCommentFrameAttachment(id: string): boolean {
  return frameAttachmentIds.has(id);
}

let framing = false;

/**
 * Imports the annotated frame of each video comment in `draft` as a draft attachment. Null while another
 * send imports frames (a doubled Send). A frame that is missing (an export that failed) is left out;
 * the comment still goes with its timecode and note.
 */
export async function importVideoCommentFrames(
  draft: ComposerDraft,
  importFiles: (files: File[], attached: () => number) => Promise<DraftAttachment[]>,
): Promise<{ draft: ComposerDraft; images: Map<string, SelectionNoteImage> } | null> {
  const notes = (draft.selectionNotes ?? []).filter((note) => note.video);
  if (notes.length === 0) return { draft, images: new Map() };
  if (framing) return null;
  framing = true;
  try {
    const files = await Promise.all(
      notes.map(async (note) => {
        const png = await videoCommentPng(note.id).catch(() => undefined);
        return png && note.video
          ? { id: note.id, file: new File([png], videoCommentImageName(note.video), { type: "image/png" }) }
          : null;
      }),
    );
    const present = files.filter((item) => item !== null);
    if (present.length === 0) return { draft, images: new Map() };
    const imported = await importFiles(
      present.map((item) => item.file),
      () => draft.attachments.length,
    ).catch(() => []);
    const images = new Map<string, SelectionNoteImage>();
    imported.forEach((attachment, index) => {
      const item = present[index];
      if (!item) return;
      frameAttachmentIds.add(attachment.id);
      images.set(item.id, { attachmentId: attachment.id, name: attachment.name });
    });
    return { draft: { ...draft, attachments: [...draft.attachments, ...imported] }, images };
  } finally {
    framing = false;
  }
}
