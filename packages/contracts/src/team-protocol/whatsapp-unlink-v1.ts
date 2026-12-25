import { adminRoute, empty, fields, identifier, type OptionalRouteCodec } from "./admin-wire";

export const WHATSAPP_UNLINK_CAPABILITY = "whatsapp-unlink-v1";

export const WHATSAPP_UNLINK_ROUTES = {
  unlink: "/v1/admin/connectors/whatsapp/unlink",
} as const;

export const WHATSAPP_UNLINK_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [WHATSAPP_UNLINK_ROUTES.unlink, adminRoute(fields({ workspaceId: identifier }), empty)],
]);
