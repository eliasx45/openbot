import {
  type HostVoiceLanguageInput,
  type HostVoiceModel,
  type HostVoiceModelChange,
  parseHostVoiceLanguageInput,
  parseHostVoiceModelChange,
} from "@openbot/contracts/ipc";
import {
  HOST_VOICE_LANGUAGE_CAPABILITY,
  HOST_VOICE_LANGUAGE_ROUTES,
} from "@openbot/contracts/team-protocol/host-voice-language-v1";
import {
  HOST_VOICE_MODEL_CAPABILITY,
  HOST_VOICE_MODEL_ROUTES,
} from "@openbot/contracts/team-protocol/host-voice-model-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAdmin } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson, requireAdmin } from "./request-helpers";

const CAPABILITY_BY_ROUTE: ReadonlyMap<string, string> = new Map([
  [HOST_VOICE_MODEL_ROUTES.settings, HOST_VOICE_MODEL_CAPABILITY],
  [HOST_VOICE_MODEL_ROUTES.change, HOST_VOICE_MODEL_CAPABILITY],
  [HOST_VOICE_LANGUAGE_ROUTES.update, HOST_VOICE_LANGUAGE_CAPABILITY],
]);

function withoutLanguage({ modelId, models }: HostVoiceModel): HostVoiceModel {
  return { modelId, models };
}

export async function routeHostVoiceModel(
  context: TeamApiRequestContext,
  admin: TeamApiAdmin | undefined,
): Promise<RouteOutcome> {
  const { method, url, capabilities, member, request, json } = context;
  const capability = CAPABILITY_BY_ROUTE.get(url.pathname);
  if (method !== "POST" || !capability) return "unmatched";
  const voiceModel = admin?.voiceModel;
  if (!voiceModel || !capabilities.has(capability))
    throw new HttpError(400, sourceText("error.team.hostVoiceModelUnsupported"));
  requireAdmin(member);
  const body = await readJson(request);
  const answer = (snapshot: HostVoiceModel) =>
    json(200, capabilities.has(HOST_VOICE_LANGUAGE_CAPABILITY) ? snapshot : withoutLanguage(snapshot));
  if (url.pathname === HOST_VOICE_MODEL_ROUTES.settings) return answer(await runCauseEffect(voiceModel.snapshot()));
  if (url.pathname === HOST_VOICE_LANGUAGE_ROUTES.update) {
    const input = parsed<HostVoiceLanguageInput>(parseHostVoiceLanguageInput, body);
    return answer(await runCauseEffect(voiceModel.setLanguage(input)));
  }
  const change = parsed<HostVoiceModelChange>(parseHostVoiceModelChange, body);
  return answer(await runCauseEffect(voiceModel.change(change)));
}

function parsed<T>(parse: (value: unknown) => T, body: unknown): T {
  try {
    return parse(body);
  } catch {
    throw new HttpError(400, sourceText("error.team.requestFailed"));
  }
}
