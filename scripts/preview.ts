import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { withoutElectronRuntimeFlags } from "./electron-spawn-env";
import { packageCommand, resolvePackageBin } from "./package-bin";

const logger = createOpenBotLogger("preview");

const projectRoot = resolve(import.meta.dirname, "..");
const executable = resolvePackageBin(projectRoot, "electron-vite");
const { command, args, options } = packageCommand(executable, ["preview", ...process.argv.slice(2)]);
const child = spawn(command, args, {
  ...options,
  cwd: projectRoot,
  env: { ...withoutElectronRuntimeFlags(process.env), OPENBOT_APP_VARIANT: "preview" },
});

child.once("error", (error) => {
  logger.error("Could not start electron-vite preview:", error.message);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  if (signal) {
    process.exitCode = 1;
    return;
  }
  process.exitCode = code ?? 0;
});
