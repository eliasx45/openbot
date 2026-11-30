import type { AttachmentSummary } from "@openbot/contracts/ipc";
import { rememberedMediaSize, rememberMediaSize } from "./media-size-memory";

/**
 * Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the pictures a chat showed lately
 * stay loaded, so a chat opened again draws them complete in the click's task. A chat picture that nothing shows
 * any more drops out of the renderer's memory cache within seconds, and a chat opened again waited a frame or
 * two for it before it came into view. Bounded by count, and by size: only previews and smaller pictures are kept
 * (about 50-150 kB each), never full-size originals.
 */
const KEPT_IMAGES = 96;
/** A chat picture's preview is at most 768 px on its longest edge (`ATTACHMENT_PREVIEW_EDGE`). */
const KEPT_IMAGE_MAX_PIXELS = 768 * 768;

const kept = new Map<string, HTMLImageElement>();

export function keepRecentChatImage(image: HTMLImageElement): void {
  const source = image.currentSrc || image.src;
  if (!source || source.startsWith("data:") || !image.complete) return;
  if (image.naturalWidth * image.naturalHeight > KEPT_IMAGE_MAX_PIXELS) return;
  const known = kept.get(source);
  kept.delete(source);
  if (known) {
    kept.set(source, known);
    return;
  }
  const copy = new Image();
  copy.decoding = "async";
  copy.src = source;
  kept.set(source, copy);
  while (kept.size > KEPT_IMAGES) {
    const oldest = kept.keys().next();
    if (oldest.done) break;
    kept.delete(oldest.value);
  }
}

/** How many pictures are kept (tests and the perf harness). */
export function keptRecentChatImages(): number {
  return kept.size;
}

const WARMED_PICTURES = 8;
const warming = new Set<string>();

/**
 * Fork (docs/fork/FEATURES.md, "Chat switch shows the chat in the next frame"): the pictures of a chat about to
 * open (the reader points at it in the sidebar) load ahead, so the click shows them complete in their final box:
 * their size is remembered for the picture's box and the loaded preview stays kept. Only the newest pictures,
 * the ones the chat's latest view shows.
 */
export function warmChatPictures(attachments: readonly AttachmentSummary[]): void {
  let started = 0;
  for (let index = attachments.length - 1; index >= 0 && started < WARMED_PICTURES; index -= 1) {
    const attachment = attachments[index];
    const source = attachment?.kind === "image" ? attachment.previewUrl : null;
    if (!attachment || !source || kept.has(source) || warming.has(source)) continue;
    started += 1;
    warming.add(source);
    const image = new Image();
    image.decoding = "async";
    const done = () => {
      warming.delete(source);
      if (image.naturalWidth <= 0 || image.naturalHeight <= 0) return;
      if (!rememberedMediaSize(attachment.id))
        rememberMediaSize(attachment.id, { width: image.naturalWidth, height: image.naturalHeight });
      keepRecentChatImage(image);
    };
    image.addEventListener("load", done, { once: true });
    image.addEventListener("error", () => warming.delete(source), { once: true });
    image.src = source;
  }
}
