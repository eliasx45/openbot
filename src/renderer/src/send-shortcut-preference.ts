import type { QuoteShortcutModifier } from "@openbot/ui/features/conversation/SelectionActions";
import {
  parseSendShortcutMode,
  resolveSendShortcut,
  type SendShortcutMode,
  type ShortcutPlatform,
} from "@openbot/ui/features/conversation/send-shortcut";
import { createSignal } from "solid-js";

export { sendShortcutAriaKey, sendShortcutHintKey } from "@openbot/ui/features/conversation/send-shortcut";

export function createModePreference<Mode extends string>(key: string, decode: (stored: string | null) => Mode) {
  return createShortcutPreference(key, decode, (mode) => mode);
}

export function createShortcutPreference<Value>(
  key: string,
  decode: (stored: string | null) => Value,
  encode: (value: Value) => string | null,
  hot = import.meta.hot,
) {
  let pending: Value | undefined;
  function read(storage?: Pick<Storage, "getItem" | "setItem">): Value {
    if (pending !== undefined) return pending;
    let stored: string | null = null;
    try {
      stored = (storage ?? window.localStorage).getItem(key);
    } catch {}
    return decode(stored);
  }

  const [mode, update] = createSignal<Value>(() => read());
  function persist(next: Value): Value {
    try {
      const stored = encode(next);
      if (stored === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, stored);
      pending = undefined;
    } catch {
      pending = next;
    }
    return next;
  }

  function modify(change: (previous: Value) => Value): void {
    update((previous) => persist(change(previous)));
  }

  function save(next: Value): void {
    modify(() => next);
  }

  if (typeof window !== "undefined") {
    const refresh = (event: StorageEvent) => {
      if (event.key === key || event.key === null) update(() => read());
    };
    window.addEventListener("storage", refresh);
    hot?.dispose(() => window.removeEventListener("storage", refresh));
  }
  return { read, save, modify, mode };
}

const shortcut = createModePreference<SendShortcutMode>("openbot:send-shortcut-mode", parseSendShortcutMode);
export const readSendShortcutMode = shortcut.read;
export const setSendShortcutMode = shortcut.save;
export const useSendShortcutMode = () => shortcut.mode;

export function currentDevicePlatform(): ShortcutPlatform {
  const platform = navigator.platform;
  if (/mac/i.test(platform)) return "darwin";
  return /win/i.test(platform) ? "win32" : "linux";
}

export function deviceSendShortcut(appPlatform: ShortcutPlatform = currentDevicePlatform()) {
  return resolveSendShortcut(shortcut.mode(), appPlatform);
}

export function deviceQuoteShortcut(appPlatform?: "darwin" | "win32" | "linux"): QuoteShortcutModifier {
  return (appPlatform ?? currentDevicePlatform()) === "darwin" ? "meta" : "ctrl";
}
