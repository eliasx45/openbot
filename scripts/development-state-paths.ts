import { homedir } from "node:os";
import { posix } from "node:path";

export function resolveDevelopmentAppDataRoot(
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
  homeDirectory = homedir(),
): string {
  switch (platform) {
    case "win32": {
      const configured = environment.APPDATA?.trim();
      if (configured) return configured;
      throw new Error("APPDATA is not set. OpenBot dev state was not changed.");
    }
    case "darwin":
      return posix.join(homeDirectory, "Library/Application Support");
    default:
      return environment.XDG_CONFIG_HOME?.trim() || posix.join(homeDirectory, ".config");
  }
}
