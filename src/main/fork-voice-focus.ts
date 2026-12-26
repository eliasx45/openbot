import { systemPreferences, type WebContents } from "electron";

export function forwardVoiceFocus(contents: WebContents): void {
  if (process.platform !== "darwin") return;
  contents.ipc.on("fork:agent-voice", (event) => {
    if (event.senderFrame !== contents.mainFrame || contents.isAudioMuted()) return;
    systemPreferences.postNotification("run.openbot.agentVoicePulse", {}, true);
  });
}
