import type { AppTextKey } from "@openbot/i18n";

export const SEND_SHORTCUT_MODES = ["enter", "mod-enter"] as const;
export type SendShortcutMode = (typeof SEND_SHORTCUT_MODES)[number];
export type ShortcutPlatform = "darwin" | "linux" | "win32";

const shortcuts = {
  enter: {
    aria: "Enter",
    send: "composer.send.hint.enter",
    save: "composer.save.hint.enter",
    setting: "settings.sendShortcut.enter",
  },
  "ctrl-enter": {
    aria: "Control+Enter",
    send: "composer.send.hint.modEnterWin",
    save: "composer.save.hint.modEnterWin",
    setting: "settings.sendShortcut.modEnterWin",
  },
  "meta-enter": {
    aria: "Meta+Enter",
    send: "composer.send.hint.modEnterMac",
    save: "composer.save.hint.modEnterMac",
    setting: "settings.sendShortcut.modEnterMac",
  },
} as const;

export type SendShortcut = keyof typeof shortcuts;

const modifiedEnter: Record<ShortcutPlatform, SendShortcut> = {
  darwin: "meta-enter",
  linux: "ctrl-enter",
  win32: "ctrl-enter",
};

export function parseSendShortcutMode(value: unknown): SendShortcutMode {
  return SEND_SHORTCUT_MODES.find((mode) => mode === value) ?? SEND_SHORTCUT_MODES[0];
}

export function resolveSendShortcut(mode: SendShortcutMode, platform: ShortcutPlatform): SendShortcut {
  return mode === "mod-enter" ? modifiedEnter[platform] : "enter";
}

type EnterKey = Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

export function isSendShortcutKey(event: EnterKey, shortcut: SendShortcut): boolean {
  const { key, altKey, shiftKey, ctrlKey, metaKey } = event;
  return (
    key === "Enter" &&
    !altKey &&
    !shiftKey &&
    ctrlKey === (shortcut === "ctrl-enter") &&
    metaKey === (shortcut === "meta-enter")
  );
}

export function submitsOnEnter(
  event: EnterKey,
  shortcut: SendShortcut = "enter",
  field: "single" | "multi" = "multi",
): boolean {
  if (shortcut === "enter") return event.key === "Enter" && (field === "single" || !event.shiftKey);
  return isSendShortcutKey(event, shortcut);
}

export function sendShortcutAriaKey(shortcut: SendShortcut) {
  return shortcuts[shortcut].aria;
}

export function sendShortcutHintKey(shortcut: SendShortcut, action: "send" | "save"): AppTextKey {
  return shortcuts[shortcut][action];
}

export function sendShortcutLabel(mode: SendShortcutMode, platform: ShortcutPlatform): AppTextKey {
  return shortcuts[resolveSendShortcut(mode, platform)].setting;
}
