// Fork (docs/fork/FEATURES.md, "⌥Space launcher"): the preview has no launcher window; settings answer as off.
import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import { DEFAULT_LAUNCHER_PREFERENCE, launcherAccelerator } from "@openbot/contracts/planner-launcher";

export function mockLauncher(): OpenBotDesktopApi["launcher"] {
  const status = () => ({
    ...DEFAULT_LAUNCHER_PREFERENCE,
    accelerator: launcherAccelerator(DEFAULT_LAUNCHER_PREFERENCE.hotkey),
    registered: false,
    conflicts: [],
    refused: false,
  });
  const off = () => () => undefined;
  return {
    open: async () => undefined,
    status: async () => status(),
    configure: async () => status(),
    checkHotkey: async () => [],
    onItemOpened: off,
    dismissed: async () => undefined,
    requestFocus: async () => undefined,
    setHeight: async () => undefined,
    openItem: async () => undefined,
    pickBot: async () => null,
    ask: async () => {
      throw new Error("The preview has no bots to ask.");
    },
    recentNotes: async () => [],
    onShown: off,
    onHide: off,
    onAnswer: off,
  };
}
