import { existsSync } from "node:fs";
import { join } from "node:path";
import { cliSpawnTarget } from "../src/backend/cli";

export function resolvePackageBin(root: string, name: string) {
  const fallback = join(root, "node_modules", ".bin", name);
  if (process.platform !== "win32") return fallback;
  return [`${fallback}.exe`, `${fallback}.cmd`].find((path) => existsSync(path)) ?? fallback;
}

export function packageCommand(executable: string, arguments_: readonly string[]) {
  const { command, args, windowsVerbatimArguments } = cliSpawnTarget(executable, arguments_);
  return { command, args, options: { shell: false, stdio: "inherit", windowsVerbatimArguments } as const };
}
