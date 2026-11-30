// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): Settings › General › Planner › Quick launcher.
// The switch, the shortcut (⌥Space by default) and its conflict check: macOS's own shortcuts and launcher apps
// that use the same keys (from the main process), and OpenBot's own shortcuts (here). A shortcut that another
// app may use is not taken until the user says "Use anyway".

import type { LauncherHotkey, LauncherHotkeyConflict, LauncherHotkeyStatus } from "@openbot/contracts/planner-launcher";
import {
  DEFAULT_LAUNCHER_HOTKEY,
  isLauncherHotkey,
  launcherHotkeyText,
  sameLauncherHotkey,
} from "@openbot/contracts/planner-launcher";
import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemTitle, SwitchField } from "@openbot/ui";
import {
  resolveShortcut,
  SHORTCUT_COMMANDS,
  SHORTCUT_TITLES,
  type ShortcutCommand,
} from "@openbot/ui/features/settings/keyboard-shortcuts";
import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js";
import { shortcutEnvironment, useShortcutOverrides } from "../../keyboard-shortcut-preference";
import { currentDevicePlatform } from "../../send-shortcut-preference";

const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "CapsLock",
  "Fn",
]);

/** OpenBot's own shortcut on these keys, if any: the hotkey would take them from OpenBot too. */
function ownShortcutOn(
  hotkey: LauncherHotkey,
  owns: (command: ShortcutCommand) => LauncherHotkey,
): ShortcutCommand | null {
  return SHORTCUT_COMMANDS.find((command) => sameLauncherHotkey(owns(command), hotkey)) ?? null;
}

export function LauncherSettings() {
  const { t } = useText();
  const api = typeof window === "undefined" ? undefined : window.openbot?.launcher;
  const mac = currentDevicePlatform() === "darwin";
  const overrides = useShortcutOverrides();
  const [status, setStatus] = createSignal<LauncherHotkeyStatus | null>(null);
  const [recording, setRecording] = createSignal(false);
  const [invalid, setInvalid] = createSignal(false);
  const [failed, setFailed] = createSignal(false);

  onSettled(() => {
    void api
      ?.status()
      .then(setStatus)
      .catch(() => setFailed(true));
  });

  const configure = (input: Parameters<NonNullable<typeof api>["configure"]>[0]) => {
    void api
      ?.configure(input)
      .then((next) => {
        setStatus(next);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  };

  const own = createMemo(() => {
    const current = status();
    if (!current) return null;
    return ownShortcutOn(current.hotkey, (command) => resolveShortcut(command, overrides(), shortcutEnvironment()));
  });

  const conflictText = (conflict: LauncherHotkeyConflict) =>
    t(conflict.likely ? "app.launcher.settings.conflictLikely" : "app.launcher.settings.conflict", {
      name: conflict.name,
    });

  const down = (event: KeyboardEvent) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.code === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      stop();
      return;
    }
    if (event.repeat || MODIFIER_CODES.has(event.code)) return;
    const hotkey = {
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
      meta: event.metaKey,
      code: event.code,
    };
    if (!isLauncherHotkey(hotkey)) {
      setInvalid(true);
      return;
    }
    stop();
    configure({ hotkey });
  };

  function start(): void {
    if (recording()) return;
    setInvalid(false);
    setRecording(true);
    window.addEventListener("keydown", down, true);
    window.addEventListener("blur", stop);
  }

  function stop(): void {
    if (!recording()) return;
    setRecording(false);
    window.removeEventListener("keydown", down, true);
    window.removeEventListener("blur", stop);
  }
  onCleanup(stop);

  const keys = () => launcherHotkeyText(status()?.hotkey ?? DEFAULT_LAUNCHER_HOTKEY, mac);
  const blocked = () => {
    const current = status();
    return current?.enabled && !current.registered && current.conflicts.length > 0 && !current.allowConflict;
  };

  return (
    <Show when={api}>
      <SwitchField
        data-settings-row="app.launcher.settings.title"
        checked={status()?.enabled ?? true}
        onChange={(enabled) => configure({ enabled })}
        label={t("app.launcher.settings.title")}
        description={t("app.launcher.settings.description")}
      />
      <Show when={status()?.enabled}>
        <Item data-settings-row="app.launcher.settings.change" class="settings-modal-row launcher-settings">
          <ItemContent>
            <ItemTitle>{keys()}</ItemTitle>
            <ItemDescription>
              <Show when={invalid()}>
                <span role="alert">{t("app.launcher.settings.invalid")}</span>
              </Show>
              <For each={status()?.conflicts ?? []}>
                {(conflict) => <span role="alert">{conflictText(conflict)} </span>}
              </For>
              <Show when={own()}>
                {(command) => (
                  <span role="alert">
                    {t("app.launcher.settings.ownConflict", { command: t(SHORTCUT_TITLES[command()]) })}
                  </span>
                )}
              </Show>
              <Show when={status()?.refused || failed()}>
                <span role="alert">{t("app.launcher.settings.refused")}</span>
              </Show>
              <Show when={status()?.registered && !invalid()}>
                {t("app.launcher.settings.ready", { keys: keys() })}
              </Show>
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Show when={blocked()}>
              <Button type="button" variant="ghost" size="sm" onClick={() => configure({ allowConflict: true })}>
                {t("app.launcher.settings.useAnyway")}
              </Button>
            </Show>
            <Show
              when={
                status() && !sameLauncherHotkey(status()?.hotkey ?? DEFAULT_LAUNCHER_HOTKEY, DEFAULT_LAUNCHER_HOTKEY)
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => configure({ hotkey: DEFAULT_LAUNCHER_HOTKEY })}
              >
                {t("app.launcher.settings.reset")}
              </Button>
            </Show>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t("app.launcher.settings.change")}
              aria-pressed={recording() ? "true" : "false"}
              onClick={start}
              onBlur={stop}
            >
              {recording() ? t("app.launcher.settings.recording") : keys()}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => void api?.open({ tab: "today" })}>
              {t("app.launcher.settings.openNow")}
            </Button>
          </ItemActions>
        </Item>
      </Show>
    </Show>
  );
}
