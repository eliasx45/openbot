import { createOpenBotLogger } from "@openbot/logging";
import { Effect } from "effect";
import { app } from "electron";
import { desktopOpensFileWindows } from "./linux-file-picker-portal";

const logger = createOpenBotLogger("linux-file-window");

const ANY_TEXT_FILE = "/openbot.txt";

const gtkLoadsPictures = Effect.tryPromise(() => app.getFileIcon(ANY_TEXT_FILE, { size: "small" })).pipe(
  Effect.as(true),
  Effect.orElseSucceed(() => false),
);

const checkFileWindows = Effect.fn("LinuxFileWindow.check")(function* () {
  if (yield* desktopOpensFileWindows()) return true;
  if (yield* gtkLoadsPictures) return true;
  logger.warn("File windows are off: the desktop has no file chooser portal, and GTK cannot load pictures.");
  return false;
});

let checked: Promise<boolean> | undefined;
let confirmed = process.platform !== "linux";

export function fileWindowsConfirmed(): boolean {
  return confirmed;
}

export function fileWindowsWork(): Promise<boolean> {
  if (process.platform !== "linux") return Promise.resolve(true);
  checked ??= app
    .whenReady()
    .then(() => Effect.runPromise(checkFileWindows()))
    .then((work) => {
      confirmed = work;
      return work;
    });
  return checked;
}
