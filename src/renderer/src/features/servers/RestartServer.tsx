import { RestartServerDialog } from "@openbot/ui/features/servers/RestartServerDialog";
import { Show } from "solid-js";
import { useAuth } from "../account/account-context";
import { useServerSettings } from "./server-settings";
import { useServers } from "./servers-context";

export function RestartServer() {
  const { signedInAccount } = useAuth();
  const { servers } = useServers();
  const { restartConfirmServer, restartRestoreTarget, cancelRestartServer, restartConfirmedServer } =
    useServerSettings();
  return (
    <Show when={signedInAccount()}>
      <RestartServerDialog
        server={restartConfirmServer()}
        servers={servers()}
        onClose={cancelRestartServer}
        onRestart={restartConfirmedServer}
        restoreFocusTarget={restartRestoreTarget()}
      />
    </Show>
  );
}
