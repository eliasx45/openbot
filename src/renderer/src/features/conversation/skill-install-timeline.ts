import type { AgentMessage, ChatActionMarkerModel } from "@openbot/ui/data";
import { startsDay } from "./agent-message-timeline";

type SkillMarker = Extract<ChatActionMarkerModel, { kind: "skill-lifecycle" }>;

export function groupSkillInstallMarkers(
  messages: readonly AgentMessage[],
  firstUnreadMessageId?: string | null,
): AgentMessage[] {
  const rows: AgentMessage[] = [];
  let summary: { marker: SkillMarker; ids: string[] } | undefined;
  for (const [index, message] of messages.entries()) {
    const previous = messages[index - 1];
    const prior = previous && installMarker(previous);
    const marker = installMarker(message);
    if (
      !previous ||
      !prior ||
      !marker ||
      prior.skillId !== marker.skillId ||
      prior.revision !== marker.revision ||
      firstUnreadMessageId === message.id ||
      startsDay(previous, message)
    ) {
      rows.push(message);
      summary = undefined;
      continue;
    }

    if (!summary) {
      const ids = [previous.id];
      const actionMarker = { ...prior, installMessageIds: ids };
      summary = { marker: actionMarker, ids };
      rows[rows.length - 1] = { ...previous, actionMarker };
    }
    summary.ids.push(message.id);
    summary.marker.timestamp = marker.timestamp;
  }
  return rows;
}

function installMarker(message: AgentMessage): SkillMarker | null {
  const marker = message.actionMarker;
  return marker?.kind === "skill-lifecycle" && marker.action === "installed" ? marker : null;
}
