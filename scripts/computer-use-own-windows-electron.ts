import { createInterface } from "node:readline";
import { app, screen } from "electron";
import { createBackgroundWindow } from "../src/backend/browser-host";
import { createComputerUseHighlightWindow } from "../src/main/main-window";

void app.whenReady().then(() => {
  const background = createBackgroundWindow();
  background.setBounds({ x: 0, y: 0, width: 1, height: 1 });
  const windows = { highlight: createComputerUseHighlightWindow(screen.getPrimaryDisplay().bounds), background };
  createInterface({ input: process.stdin }).on("line", (shown) => {
    for (const [name, window] of Object.entries(windows)) {
      if (name === shown) window.showInactive();
      else window.hide();
    }
    const visible = Object.entries(windows).flatMap(([name, window]) => (window.isVisible() ? [name] : []));
    process.stdout.write(`visible ${visible.join() || "none"}\n`);
  });
  process.stdout.write("ready\n");
});
