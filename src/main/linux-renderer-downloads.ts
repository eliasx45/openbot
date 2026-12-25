import { session, shell } from "electron";
import { downloadFileName, uniqueDownloadPath } from "../backend/download-path";
import { downloadsFolder } from "./downloads-folder";
import { fileWindowsConfirmed } from "./linux-file-window";

export function saveRendererDownloadsWithoutFileWindow(): void {
  if (process.platform !== "linux") return;
  const reserved = new Set<string>();
  session.defaultSession.on("will-download", (_event, item) => {
    if (fileWindowsConfirmed()) return;
    const path = uniqueDownloadPath(downloadsFolder(), downloadFileName(item.getFilename()) || "download", reserved);
    reserved.add(path);
    item.setSavePath(path);
    item.once("done", (_done, state) => {
      reserved.delete(path);
      if (state === "completed") shell.showItemInFolder(path);
    });
  });
}
