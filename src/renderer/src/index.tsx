import { Toaster } from "@openbot/ui";
import { setMermaidRenderHost } from "@openbot/ui/features/conversation/mermaid-diagram";
import { installHiddenVideoPause } from "@openbot/ui/hidden-video-pause";
import { installPointerFocusGuard } from "@openbot/ui/pointer-focus";
import { markStartupPending } from "@openbot/ui/startup-settled";
import { render } from "@solidjs/web";
import "katex/contrib/copy-tex";
import "./selection-copy";
import { App } from "./App";
import { startActionSounds } from "./action-sounds";
import { syncAppearance } from "./appearance-choice";
import "./dev-worktree";
import { GameWindow } from "./features/game-studio/GameWindow";
import { registerPlannerItemCards } from "./features/planner/planner-item-cards";
import { readSavedAppWindowId, SavedAppWindow } from "./features/saved-apps/fork-saved-app-window";
import { createRemoteChatContent, RemoteChatContentProvider } from "./features/servers/remote-chat-content";
import { WindowBackdropBubbles } from "./features/window/backdrop-bubbles";
import {
  readChatWindowTarget,
  readDashboardWindowTarget,
  readEmailWindowTarget,
  readGameWindowTarget,
} from "./features/window/chat-window";
import { syncGlassContrast } from "./fork-glass-contrast";
import { I18nProvider } from "./i18n-context";
import { syncWindowButtonsScale } from "./interface-size";
import { syncLogoColor } from "./logo-color";
import { startRendererTiming } from "./renderer-timing";
import "./styles.css";
import { installWindowFailureReports, WindowBoundary } from "./window-failure";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Renderer root element was not found.");
}

performance.mark("openbot:renderer-start");
if (__OPENBOT_PERF_PROBES__) {
  const { installRendererPerfProbes } = await import("./perf-probes");
  installRendererPerfProbes();
}
installPointerFocusGuard();
installHiddenVideoPause();
if (typeof window.openbot?.forkRenderMermaid === "function") {
  setMermaidRenderHost((request) => window.openbot.forkRenderMermaid(request));
}
registerPlannerItemCards(); // Fork (docs/fork/FEATURES.md #151): ```openbot-planner blocks as item cards.
syncAppearance({ windowGlass: true });
syncGlassContrast();
syncLogoColor();
syncWindowButtonsScale();
startActionSounds();
startRendererTiming();

const gameWindow = readGameWindowTarget(window.location.search);
// Fork (docs/fork/FEATURES.md #123): a saved app's own window shows only the app.
const savedAppWindowId = readSavedAppWindowId(window.location.search);
const chatWindow = readChatWindowTarget(window.location.search);
const emailWindow = readEmailWindowTarget(window.location.search);
const dashboardWindow = readDashboardWindowTarget(window.location.search);
// Fork (docs/fork/FEATURES.md #164): the main window's first chat goes first; work it does not need waits.
if (!gameWindow && !savedAppWindowId && !chatWindow && !emailWindow && !dashboardWindow) markStartupPending();

installWindowFailureReports();

render(
  () => (
    <WindowBoundary>
      <RemoteChatContentProvider value={createRemoteChatContent(window.openbot.hostAdmin)}>
        {gameWindow ? (
          <I18nProvider waitForLanguage>
            <GameWindow target={gameWindow} />
            <Toaster />
          </I18nProvider>
        ) : savedAppWindowId ? (
          <SavedAppWindow id={savedAppWindowId} />
        ) : (
          <WindowBackdropBubbles>
            <App chatWindow={chatWindow} emailWindow={emailWindow} dashboardWindow={dashboardWindow} />
          </WindowBackdropBubbles>
        )}
      </RemoteChatContentProvider>
    </WindowBoundary>
  ),
  root,
);
