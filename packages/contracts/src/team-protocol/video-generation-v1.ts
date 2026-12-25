import { isVideoGenerationInfo, type VideoGenerationInfo } from "../ipc-conversation-messages";
import { withBoundedConversationField } from "./conversation-field-budget";
import type { TeamProtocolV7BaseJsonValue } from "./v7-base";

export const TEAM_VIDEO_GENERATION_CAPABILITY = "video-generation-v1";

function v1VideoGeneration(value: VideoGenerationInfo): VideoGenerationInfo {
  return {
    ...(value.prompt === undefined ? {} : { prompt: value.prompt }),
    aspectRatio: value.aspectRatio,
    ...(value.durationSeconds === undefined ? {} : { durationSeconds: value.durationSeconds }),
    ...(value.resolution === undefined ? {} : { resolution: value.resolution }),
    ...(value.error === undefined ? {} : { error: value.error }),
  };
}

function encodeV1Video(input: unknown): string {
  if (!isVideoGenerationInfo(input)) throw new Error("Invalid conversation video generation.");
  return JSON.stringify(v1VideoGeneration(input));
}

export function withConversationVideoGeneration(
  projected: TeamProtocolV7BaseJsonValue,
  source: unknown,
): TeamProtocolV7BaseJsonValue {
  return withBoundedConversationField(projected, source, "videoGeneration", encodeV1Video);
}
