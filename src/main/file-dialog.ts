import { sourceText } from "@openbot/i18n/source";
import {
  type BrowserWindow,
  dialog,
  type OpenDialogOptions,
  type OpenDialogReturnValue,
  type SaveDialogOptions,
  type SaveDialogReturnValue,
} from "electron";
import { fileWindowsWork } from "./linux-file-window";

async function requireFileWindows(): Promise<void> {
  if (!(await fileWindowsWork())) throw new Error(sourceText("error.app.fileWindowUnavailable"));
}

export async function showOpenDialog(
  parent: BrowserWindow | null,
  options: OpenDialogOptions,
): Promise<OpenDialogReturnValue> {
  await requireFileWindows();
  return parent && !parent.isDestroyed() ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
}

export async function showSaveDialog(
  parent: BrowserWindow | null,
  options: SaveDialogOptions,
): Promise<SaveDialogReturnValue> {
  await requireFileWindows();
  return parent && !parent.isDestroyed() ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
}
