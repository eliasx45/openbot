import type { AvatarColor } from "@openbot/contracts/ipc";
import type { ConversationProps } from "./conversation-types";

export function ownChatColor(
  view: Pick<ConversationProps, "currentUserChatColor" | "presence" | "isOwnSender">,
): AvatarColor | undefined {
  return view.currentUserChatColor === undefined
    ? view.presence.members.find((member) => view.isOwnSender(member.id))?.chatColor
    : (view.currentUserChatColor ?? undefined);
}
