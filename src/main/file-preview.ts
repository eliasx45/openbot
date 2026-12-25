import { readFile, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { attachmentMimeTypeForName } from "@openbot/contracts/attachment-files";
import { isChatVisualMimeType } from "@openbot/contracts/chat-visual";
import { ATTACHMENT_LIMITS } from "@openbot/contracts/input-limits";
import { type FilePreview, filePreviewKindForFile } from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { attachmentCall } from "../backend/attachment-effects";
import { filePreviewPages } from "./file-preview-pages";

export function mimeTypeForName(name: string) {
  return attachmentMimeTypeForName(name);
}

function registerPreview(preview: FilePreview, generation: number, folder?: string): FilePreview {
  const { mimeType, bytes, name } = preview;
  if (!bytes) return preview;
  const pageUrl = filePreviewPages.add(mimeType, bytes, generation, folder, name);
  return pageUrl ? { ...preview, pageUrl } : preview;
}

export function filePreviewFromBytes(name: string, bytes: Uint8Array, generation: number): FilePreview {
  if (bytes.byteLength > ATTACHMENT_LIMITS.fileBytes) throw new Error(sourceText("error.attachment.previewTooLarge"));
  const mimeType = mimeTypeForName(name);
  const kind = filePreviewKindForFile(name, mimeType);
  if (kind === "none") return { name, size: bytes.byteLength, mimeType, previewKind: kind, bytes: null };
  return registerPreview({ name, size: bytes.byteLength, mimeType, previewKind: kind, bytes }, generation);
}

export const localFilePreview = Effect.fn("FilePreview.local")(function* (
  path: string,
  name: string,
  size: number,
  generation: number,
  maxBytes: number = ATTACHMENT_LIMITS.fileBytes,
) {
  const mimeType = mimeTypeForName(name);
  const limit = Math.min(maxBytes, ATTACHMENT_LIMITS.fileBytes);
  const previewKind = size > limit ? "none" : filePreviewKindForFile(name, mimeType);
  const preview: FilePreview = { name, size, mimeType, previewKind, bytes: null };
  if (previewKind === "none") return preview;

  const bytes = new Uint8Array(yield* attachmentCall(() => readFile(path)));
  const folder = isChatVisualMimeType(mimeType)
    ? yield* attachmentCall(() => realpath(dirname(path))).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  return registerPreview({ ...preview, bytes }, generation, folder);
});
