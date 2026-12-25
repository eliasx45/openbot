import type { BrowserWindow, OpenDialogOptions } from "electron";
import { showOpenDialog } from "./file-dialog";

let picking = false;

export async function pickFolder(
  parent: BrowserWindow | null,
  options: OpenDialogOptions,
): Promise<string | undefined> {
  if (picking) return undefined;
  picking = true;
  const result = await showOpenDialog(parent, options).finally(() => {
    picking = false;
  });
  return result.canceled ? undefined : result.filePaths[0];
}
