import { toast } from "@openbot/ui";
import { currentText } from "@openbot/ui/text";
import { createEffect, onCleanup } from "solid-js";

export function createServerConnectionToast(
  read: () => { id: string; name: string; ready: boolean; quiet: boolean; barVisible: boolean } | null,
) {
  let serverId: string | null = null;
  let wasReady = false;
  let outage = false;
  let shown = false;
  let closedByUser = false;
  const id = () => `server-connection:${serverId}`;
  const restoredId = () => `${id()}:restored`;
  const hide = () => {
    shown = false;
    toast.dismiss(id());
  };
  createEffect(
    () => ({ value: read(), t: currentText().resolve().t }),
    ({ value, t }) => {
      if (value?.id !== serverId) {
        hide();
        toast.dismiss(restoredId());
        serverId = value?.id ?? null;
        wasReady = false;
        outage = false;
      }
      if (!value) return;
      if (value.ready) {
        hide();
        if (outage) toast.success(t("server.connection.restored", { name: value.name }), { id: restoredId() });
        wasReady = true;
        outage = false;
      } else if (value.quiet) {
        outage = false;
        hide();
      } else if (wasReady) {
        if (!outage) closedByUser = false;
        outage = true;
        if (value.barVisible) {
          hide();
          return;
        }
        if (shown || closedByUser) return;
        shown = true;
        toast(t("server.connection.reconnecting", { name: value.name }), {
          id: id(),
          description: t("server.connection.cachedHint"),
          duration: Number.POSITIVE_INFINITY,
          onDismiss: () => {
            if (!shown) return;
            shown = false;
            closedByUser = true;
          },
        });
      }
    },
  );
  onCleanup(() => {
    hide();
    toast.dismiss(restoredId());
  });
}
