import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import { CardAgent } from "@openbot/ui/features/conversation/CardAgent";
import { BrowserTakeoverCard } from "@openbot/ui/features/conversation/ConversationPrompts";
import { useText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, Loading, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { usePlatform } from "../../platform";
import { serverSupportsCapability } from "../servers/server-capabilities";
import { answerBrowserSecret } from "./browser-secret-answer";
import { browserSecretVault } from "./browser-secret-vault";
import { conversationRuntime } from "./conversation-runtime";
import { useConversationViewScope } from "./conversation-scope";
import { openBrowserTabInMainWindow } from "./open-browser-tab-in-main-window";

export function ConversationBrowserTakeover() {
  const {
    props,
    channel,
    browserTakeoverPreview,
    browserTakeoverResolution,
    browserTakeoverTab,
    openBrowserTakeoverTab,
    canOpenBrowserTakeoverTab,
    localSignIn,
    respondToBrowserTakeover,
  } = useConversationViewScope();
  const { t, errorMessage } = useText();
  const runtime = conversationRuntime(props);
  // Fork (FEATURES.md 32): the site whose Chrome sign-in the takeover tab can take. This computer only.
  const [chromeSite, setChromeSite] = createSignal<string | null>(null);
  createEffect(
    () => (props.server?.kind === "local" ? props.browserTakeover?.tabId : undefined),
    (tabId) => {
      setChromeSite(null);
      if (!tabId) return;
      window.openbot.agent.getChromeSignInSite(tabId).then(
        (site) => {
          if (props.browserTakeover?.tabId === tabId) setChromeSite(site);
        },
        () => undefined,
      );
    },
  );
  const useChromeSignIn = async (): Promise<boolean> => {
    const tabId = props.browserTakeover?.tabId;
    if (!tabId) return false;
    try {
      const result = await window.openbot.agent.signInWithChrome(tabId);
      actionToast.success(t("browser.chrome.signedIn", { site: result.site }));
      return await respondToBrowserTakeover("complete");
    } catch (error) {
      actionToast.error(errorMessage(error, t("browser.chrome.failed")));
      return false;
    }
  };
  const platform = usePlatform();
  const signInStaysOffServer = () =>
    localSignIn.blockedTakeover() !== undefined || localSignIn.needsDesktopForTakeover();
  const openPage = () => {
    const chatWindow = platform.chatWindow;
    const request = props.browserTakeover;
    if (chatWindow && request) {
      return () =>
        openBrowserTabInMainWindow({
          serverId: chatWindow.serverId,
          agentId: request.agentId,
          tabId: request.tabId,
        });
    }
    return canOpenBrowserTakeoverTab() && !signInStaysOffServer() ? () => openBrowserTakeoverTab() : undefined;
  };
  const completeHere = () =>
    !localSignIn.needsDesktopForTakeover() &&
    !(
      platform.chatWindow &&
      props.browserTakeover?.reason === "sign-in-blocked" &&
      props.server?.kind === "remote" &&
      serverSupportsCapability(props.server, "browser-sign-in")
    );
  const agentName = () =>
    (channel ? channel.interactionAgentName() : props.agent?.name) ?? t("chat.message.agentFallback");
  const takeoverAgent = createMemo(() => {
    const agentId = props.browserTakeover?.agentId ?? browserTakeoverResolution()?.agentId;
    return props.agents.find((agent) => agent.id === agentId);
  });
  return (
    <CardAgent agent={takeoverAgent()}>
      <Show when={props.browserTakeover}>
        <Loading>
          <BrowserTakeoverCard
            request={props.browserTakeover}
            agentName={agentName()}
            tab={browserTakeoverTab()}
            preview={browserTakeoverPreview().preview}
            previewStatus={browserTakeoverPreview().status}
            onOpen={openPage()}
            onComplete={completeHere() ? () => respondToBrowserTakeover("complete") : undefined}
            onCancel={() => respondToBrowserTakeover("cancel")}
            onSignInLocally={localSignIn.canStartForTakeover() ? localSignIn.startForTakeover : undefined}
            signInBlocked={localSignIn.blockedTakeover()}
            onUseChromeSignIn={chromeSite() ? useChromeSignIn : undefined}
            signInOnDesktop={localSignIn.needsDesktopForTakeover()}
            browserSecret={{
              loadPreview: runtime.browser.capturePreview,
              vault: browserSecretVault(props.server),
              onRespond: (input) =>
                answerBrowserSecret(
                  props.server?.id ?? LOCAL_SERVER_ID,
                  props.browserTakeover,
                  input,
                  runtime.agent.respondToBrowserSecret,
                ),
            }}
          />
        </Loading>
      </Show>
      <Show when={!props.browserTakeover && browserTakeoverResolution()}>
        {(resolution) => (
          <BrowserTakeoverCard
            agentName={agentName()}
            tab={resolution().tab}
            preview={resolution().preview}
            previewStatus={resolution().previewStatus}
            decision={resolution().decision}
            signInBlocked={resolution().signInBlocked}
            onComplete={async () => false}
            onCancel={async () => false}
          />
        )}
      </Show>
    </CardAgent>
  );
}
