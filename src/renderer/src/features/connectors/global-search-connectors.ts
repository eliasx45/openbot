import { Store } from "@openbot/ui";
import type { GlobalSearchAction } from "@openbot/ui/components/GlobalSearch";
import { CONNECTOR_LISTINGS } from "@openbot/ui/features/connectors/connector-catalog";
import type { ConnectorId } from "@openbot/ui/features/connectors/connectors";
import type { TextValue } from "@openbot/ui/text";
import type { ConnectorRegistry } from "./connector-registry";

export function globalSearchConnectors(
  connectors: ConnectorRegistry,
  t: TextValue["t"],
  openApp: (appId: ConnectorId) => void,
): GlobalSearchAction[] {
  return connectors.available().map((controller) => ({
    id: `app:${controller.id}`,
    label: t(CONNECTOR_LISTINGS[controller.id].title),
    detail: t("marketplace.title"),
    group: "settings",
    icon: Store,
    run: () => openApp(controller.id),
  }));
}
