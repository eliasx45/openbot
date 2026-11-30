import type { VideoCommentFrame } from "@openbot/contracts/video-comments";
import { createContext, useContext } from "solid-js";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): what a chat gives its full-screen video players. The
 * comments are the chat's waiting comment pile (the composer draft); adding one sends nothing.
 */
export interface VideoReviewComment {
  id: string;
  note: string;
  video: VideoCommentFrame;
}

export interface VideoReviewInput {
  note: string;
  video: VideoCommentFrame;
}

export interface VideoReviewApi {
  /** False where a comment cannot wait (a channel, a queued message being edited). */
  available(): boolean;
  /** The waiting comments on one video, in the pile's order. */
  comments(attachmentId: string): readonly VideoReviewComment[];
  /** Adds a comment to the pile; its id, or null when it was refused (too long, not available). */
  add(input: VideoReviewInput): string | null;
  update(id: string, input: VideoReviewInput): boolean;
  remove(id: string): void;
}

/** `null` outside a chat (the Library, workflows): a player there has no comments and must not throw. */
export const VideoReviewContext = createContext<VideoReviewApi | null>(null);

export function useVideoReview(): VideoReviewApi | undefined {
  return useContext(VideoReviewContext) ?? undefined;
}

/** The video a full-screen player shows, when it is a chat attachment. */
export interface VideoReviewSource {
  attachmentId: string;
  name: string;
}
