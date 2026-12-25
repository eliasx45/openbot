import { app } from "electron";

const desktopStores = new Map<string, "basic" | "keyring">([
  ["COSMIC", "keyring"],
  ["Deepin", "keyring"],
  ["GNOME", "keyring"],
  ["KDE", "keyring"],
  ["LXQt", "basic"],
  ["Pantheon", "keyring"],
  ["UKUI", "keyring"],
  ["Unity", "keyring"],
  ["X-Cinnamon", "keyring"],
  ["XFCE", "keyring"],
]);

function hasNativeKeyring(env: NodeJS.ProcessEnv): boolean {
  const { XDG_CURRENT_DESKTOP, DESKTOP_SESSION, KDE_SESSION_VERSION, KDE_FULL_SESSION, GNOME_DESKTOP_SESSION_ID } = env;
  for (const name of XDG_CURRENT_DESKTOP?.split(":") ?? []) {
    const store = desktopStores.get(name.trim());
    if (store) return store === "keyring";
  }
  switch (DESKTOP_SESSION) {
    case "kde":
      return KDE_SESSION_VERSION !== undefined;
    case "kde4":
    case "kde-plasma":
    case "deepin":
    case "gnome":
    case "mate":
    case "ukui":
    case "xubuntu":
      return true;
    default:
      return (
        Boolean(DESKTOP_SESSION?.includes("xfce")) ||
        GNOME_DESKTOP_SESSION_ID !== undefined ||
        (KDE_FULL_SESSION !== undefined && KDE_SESSION_VERSION !== undefined)
      );
  }
}

export function configureLinuxPasswordStore(): boolean {
  if (process.platform !== "linux" || app.commandLine.hasSwitch("password-store")) return false;
  if (hasNativeKeyring(process.env)) return false;
  const { commandLine } = app;
  commandLine.appendSwitch("password-store", "gnome-libsecret");
  return true;
}
