/**
 * Fork (perf F3): what the conversation's follow-the-latest effect watches. A streamed delta changes only
 * the last message; the effect then asks for one frame of follow-up and no forced layout.
 */
export interface FollowInputs {
  agentId: string | undefined;
  serverId: string;
  activeTurnId: string | null | undefined;
  queueSignature: string | undefined;
  lastMessageBody: string | undefined;
  lastMessageStatus: string | undefined;
  deliverySignature: string | undefined;
  loaded: boolean;
  prompt: unknown;
  unreadCount: number;
}

/** True when the follow inputs differ only in the last message (its text, status or deliveries). */
export function onlyLastMessageChanged(previous: FollowInputs, next: FollowInputs): boolean {
  return (
    previous.agentId === next.agentId &&
    previous.serverId === next.serverId &&
    previous.activeTurnId === next.activeTurnId &&
    previous.queueSignature === next.queueSignature &&
    previous.loaded === next.loaded &&
    previous.prompt === next.prompt &&
    previous.unreadCount === next.unreadCount
  );
}
