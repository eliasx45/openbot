/**
 * Fork (docs/fork/FEATURES.md #143): the measured height of a chat block whose size is only known after it
 * loads (an HTML preview, a diagram), by its content. The next time the block is drawn, for example when
 * the chat opens again, it takes that height at once, so the rows around it do not move when it loads.
 * The store keeps the newest few hundred sizes, also over a restart (localStorage, when there is one).
 */
const LIMIT = 400;
const STORAGE_KEY = "openbot.fork.rememberedBlockSizes.v1";
const SAVE_DELAY_MS = 1_000;

let sizes: Map<string, number> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function loaded(): Map<string, number> {
  if (sizes) return sizes;
  sizes = new Map();
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    const entries = raw ? JSON.parse(raw) : [];
    if (Array.isArray(entries))
      for (const entry of entries)
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number" && entry[1] > 0)
          sizes.set(entry[0], entry[1]);
  } catch {}
  return sizes;
}

function save(): void {
  if (saveTimer !== undefined) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    try {
      storage()?.setItem(STORAGE_KEY, JSON.stringify([...loaded()]));
    } catch {}
  }, SAVE_DELAY_MS);
}

/** A short key for a block: its kind and a hash of its content. */
export function blockSizeKey(kind: string, content: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${kind}:${content.length}:${(hash >>> 0).toString(36)}`;
}

export function rememberedHeight(key: string): number | undefined {
  return loaded().get(key);
}

export function rememberHeight(key: string, height: number): void {
  if (!(height > 0)) return;
  const map = loaded();
  const rounded = Math.round(height);
  if (map.get(key) === rounded) return;
  map.delete(key);
  map.set(key, rounded);
  while (map.size > LIMIT) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
  save();
}
