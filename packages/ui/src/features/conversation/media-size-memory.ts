export interface MediaSize {
  width: number;
  height: number;
}

const REMEMBERED_SIZES_LIMIT = 4_000;
const STORAGE_KEY = "openbot.media-sizes.v1";
const SAVE_DELAY_MS = 1_000;

let rememberedSizes: Map<string, MediaSize> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function isPositiveSize(size: unknown): size is MediaSize {
  return (
    typeof size === "object" &&
    size !== null &&
    "width" in size &&
    "height" in size &&
    typeof size.width === "number" &&
    typeof size.height === "number" &&
    size.width > 0 &&
    size.height > 0
  );
}

function isSizeEntry(value: unknown): value is [string, MediaSize] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && isPositiveSize(value[1]);
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function parseRememberedSizes(text: string | null): Map<string, MediaSize> {
  const sizes = new Map<string, MediaSize>();
  if (!text) return sizes;
  let entries: unknown;
  try {
    entries = JSON.parse(text);
  } catch {
    return sizes;
  }
  if (!Array.isArray(entries)) return sizes;
  for (const entry of entries.slice(-REMEMBERED_SIZES_LIMIT))
    if (isSizeEntry(entry)) sizes.set(entry[0], { width: entry[1].width, height: entry[1].height });
  return sizes;
}

function sizes(): Map<string, MediaSize> {
  if (rememberedSizes) return rememberedSizes;
  let text: string | null = null;
  try {
    text = storage()?.getItem(STORAGE_KEY) ?? null;
  } catch {
    text = null;
  }
  rememberedSizes = parseRememberedSizes(text);
  return rememberedSizes;
}

function saveSoon(): void {
  if (saveTimer !== undefined) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    try {
      storage()?.setItem(STORAGE_KEY, JSON.stringify([...sizes()]));
    } catch {
      return;
    }
  }, SAVE_DELAY_MS);
}

export function rememberMediaSize(attachmentId: string, size: MediaSize): void {
  if (size.width <= 0 || size.height <= 0) return;
  const remembered = sizes();
  const known = remembered.get(attachmentId);
  if (known?.width === size.width && known.height === size.height) return;
  remembered.delete(attachmentId);
  remembered.set(attachmentId, { width: size.width, height: size.height });
  if (remembered.size > REMEMBERED_SIZES_LIMIT) {
    const oldest = remembered.keys().next();
    if (!oldest.done) remembered.delete(oldest.value);
  }
  saveSoon();
}

export function rememberedMediaSize(attachmentId: string | undefined): MediaSize | null {
  return attachmentId === undefined ? null : (sizes().get(attachmentId) ?? null);
}
