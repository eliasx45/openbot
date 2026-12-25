import {
  WHATSAPP_UNLINK_CAPABILITY,
  WHATSAPP_UNLINK_ROUTES,
} from "@openbot/contracts/team-protocol/whatsapp-unlink-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import { parseMessagingWorkspaceInput } from "../ipc/messaging-inputs";
import type { TeamApiConnectors } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

export async function routeWhatsAppUnlink(
  context: TeamApiRequestContext,
  connectors: TeamApiConnectors | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  if (method !== "POST" || url.pathname !== WHATSAPP_UNLINK_ROUTES.unlink) return "unmatched";
  if (!connectors || !capabilities.has(WHATSAPP_UNLINK_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.connectorsUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  let input: ReturnType<typeof parseMessagingWorkspaceInput>;
  try {
    input = parseMessagingWorkspaceInput(body);
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : "A WhatsApp request is invalid.");
  }
  await runCauseEffect(connectors.messaging.disconnectWhatsAppNumber(input.workspaceId, true));
  return json(200, {});
}
