const DEFAULT_MAX_ENTRIES = 4096;
const WIDTH_TOLERANCE_PX = 1;

interface CachedRowSize {
  width: number;
  size: number;
}

export interface ChatRowSizeCache {
  get(key: PropertyKey | bigint, width: number): number | undefined;
  set(key: PropertyKey | bigint, width: number, size: number): void;
  clear(): void;
  readonly size: number;
}

/**
 * Bounded LRU cache of measured virtual chat row heights, validated against the
 * viewport width so revisits reuse exact heights while window/panel resizes
 * re-measure cleanly.
 */
export function createChatRowSizeCache(maxEntries = DEFAULT_MAX_ENTRIES): ChatRowSizeCache {
  const entries = new Map<PropertyKey | bigint, CachedRowSize>();
  const limit = Math.max(1, maxEntries);
  let lastWidth = 0;

  return {
    get(key, width) {
      const targetWidth = width > 1 ? Math.round(width) : lastWidth;
      if (targetWidth <= 1) return undefined;
      const entry = entries.get(key);
      if (!entry || Math.abs(entry.width - targetWidth) > WIDTH_TOLERANCE_PX) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.size;
    },
    set(key, width, size) {
      if (width <= 1 || size <= 0 || !Number.isFinite(size)) return;
      const roundedWidth = Math.round(width);
      lastWidth = roundedWidth;
      entries.delete(key);
      entries.set(key, { width: roundedWidth, size });
      while (entries.size > limit) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    clear() {
      entries.clear();
      lastWidth = 0;
    },
    get size() {
      return entries.size;
    },
  };
}
