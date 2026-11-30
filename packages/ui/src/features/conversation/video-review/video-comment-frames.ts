import type { VideoMark } from "@openbot/contracts/video-comments";
import { createSignal } from "solid-js";
import { paintMarks } from "./video-marks";

/**
 * Fork (docs/fork/FEATURES.md, "video-comments"): the annotated frame of each waiting video comment, as a
 * PNG (and a small thumbnail for the comment pile), kept in IndexedDB by comment id. The comment itself
 * waits in the composer draft (localStorage), which is too small for images; both survive a restart.
 * The send reads the PNG back and attaches it.
 */

const DATABASE = "openbot-video-comments";
const STORE = "frames";
/** The longest side of the attached PNG: a 4K frame is scaled to 1920 wide (models scale images down anyway). */
export const FRAME_EXPORT_SIDE = 1920;
const THUMB_WIDTH = 240;

interface StoredFrame {
  png: Blob;
  thumb: Blob;
}

const memory = new Map<string, StoredFrame>();
let opened: Promise<IDBDatabase | null> | undefined;

function database(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  opened ??= new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | undefined) {
  return database().then(
    (db) =>
      new Promise<T | undefined>((resolve) => {
        if (!db) return resolve(undefined);
        try {
          const transaction = db.transaction(STORE, mode);
          const request = run(transaction.objectStore(STORE));
          transaction.oncomplete = () => resolve(request?.result);
          transaction.onerror = () => resolve(undefined);
          transaction.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      }),
  );
}

const isStoredFrame = (value: unknown): value is StoredFrame =>
  typeof value === "object" &&
  value !== null &&
  "png" in value &&
  value.png instanceof Blob &&
  "thumb" in value &&
  value.thumb instanceof Blob;

async function readFrame(id: string): Promise<StoredFrame | undefined> {
  const kept = memory.get(id);
  if (kept) return kept;
  const stored = await transact<unknown>("readonly", (store) => store.get(id));
  return isStoredFrame(stored) ? stored : undefined;
}

const [thumbs, setThumbs] = createSignal<ReadonlyMap<string, string>>(new Map());
const asked = new Set<string>();

function showThumb(id: string, thumb: Blob): void {
  const url = URL.createObjectURL(thumb);
  setThumbs((current) => {
    const next = new Map(current);
    const old = next.get(id);
    if (old) URL.revokeObjectURL(old);
    next.set(id, url);
    return next;
  });
}

/** The thumbnail of a comment's frame (an object URL), loaded on first ask; undefined until it is ready. */
export function videoCommentThumb(id: string): string | undefined {
  const url = thumbs().get(id);
  if (url || asked.has(id)) return url;
  asked.add(id);
  void readFrame(id).then((frame) => {
    if (frame && !thumbs().has(id)) showThumb(id, frame.thumb);
  });
  return undefined;
}

const work = new Map<string, Promise<void>>();

/** Saves a comment's frame, and its thumbnail for the pile. */
export async function saveVideoCommentFrame(id: string, png: Blob, thumb: Blob): Promise<void> {
  memory.set(id, { png, thumb });
  asked.add(id);
  showThumb(id, thumb);
  await transact("readwrite", (store) => store.put({ png, thumb }, id));
  // Without IndexedDB (tests), the frame stays in memory.
  if ((await database()) && memory.get(id)?.png === png) memory.delete(id);
}

/** Keeps the export of a comment's frame, so a send waits for it. */
export function trackVideoCommentFrame(id: string, done: Promise<void>): void {
  const tracked = done.catch(() => undefined);
  work.set(id, tracked);
  void tracked.then(() => {
    if (work.get(id) === tracked) work.delete(id);
  });
}

/** The PNG of a comment's frame, after its export ends; undefined when there is none. */
export async function videoCommentPng(id: string): Promise<Blob | undefined> {
  await work.get(id);
  return (await readFrame(id))?.png;
}

export function deleteVideoCommentFrames(ids: readonly string[]): void {
  if (ids.length === 0) return;
  setThumbs((current) => {
    const next = new Map(current);
    for (const id of ids) {
      const url = next.get(id);
      if (url) URL.revokeObjectURL(url);
      next.delete(id);
      memory.delete(id);
      asked.delete(id);
    }
    return next;
  });
  void transact("readwrite", (store) => {
    for (const id of ids) store.delete(id);
    return undefined;
  });
}

/** Deletes every stored frame whose comment no longer waits anywhere (after sends and removals). */
export async function pruneVideoCommentFrames(keep: ReadonlySet<string>): Promise<void> {
  const keys = await transact<IDBValidKey[]>("readonly", (store) => store.getAllKeys());
  const stale = (keys ?? []).filter((key): key is string => typeof key === "string" && !keep.has(key));
  deleteVideoCommentFrames(stale);
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("The frame could not be encoded."))),
      type,
      quality,
    ),
  );
}

/**
 * The frame on screen with its marks: a PNG at most `FRAME_EXPORT_SIDE` on its longest side, and a JPEG
 * thumbnail. Throws when the video cannot be read (a cross-origin video without CORS).
 */
export async function renderAnnotatedFrame(
  video: HTMLVideoElement,
  marks: readonly VideoMark[],
): Promise<{ png: Blob; thumb: Blob }> {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (sourceWidth <= 0 || sourceHeight <= 0) throw new Error("The video has no frame yet.");
  const scale = Math.min(1, FRAME_EXPORT_SIDE / Math.max(sourceWidth, sourceHeight));
  const width = Math.round(sourceWidth * scale);
  const height = Math.round(sourceHeight * scale);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No canvas.");
  ctx.drawImage(video, 0, 0, width, height);
  paintMarks({ ctx, width, height, source: video, sourceWidth, sourceHeight }, marks);
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = THUMB_WIDTH;
  thumbCanvas.height = Math.max(1, Math.round((THUMB_WIDTH * height) / width));
  thumbCanvas.getContext("2d")?.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const [png, thumb] = await Promise.all([
    canvasBlob(canvas, "image/png"),
    canvasBlob(thumbCanvas, "image/jpeg", 0.82),
  ]);
  return { png, thumb };
}
