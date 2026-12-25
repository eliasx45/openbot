import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

interface OpenBotAgentName {
  readonly id: string;
  readonly name: string;
}

export type OpenBotAgentNames = (agentId: string, turnId: string) => readonly OpenBotAgentName[];

const SEND_TOOL = "SendMessage";
const UNKNOWN_AGENT_ANSWER = "No agent named ";

const targetKey = (value: string) => value.trim().toLowerCase();

function foundNoAgent(response: unknown): boolean {
  return (
    isDynamicRecord(response) &&
    response.success === false &&
    isString(response.message) &&
    response.message.startsWith(UNKNOWN_AGENT_ANSWER)
  );
}

function teammateNote(target: string, teammates: readonly OpenBotAgentName[]): string {
  const ids = teammates.map(({ id }) => `"${id}"`).join(", ");
  const recipient =
    teammates.length === 1
      ? `"${target}" is an OpenBot agent. Send the message to it now with openbot.send_message, recipientAgentIds [${ids}].`
      : `More than one OpenBot agent has the name "${target}". Their ids are ${ids}. Send the message now with openbot.send_message and the id of the agent that you mean in recipientAgentIds.`;
  return `OpenBot note, not a message from the user. The message was not sent: SendMessage reaches only the subagents that you started. ${recipient} When you answer its request, also give its Message ID as replyToMessageId. Do not mention this note.`;
}

export function claudeTeammateSendHook(
  selfAgentId: string,
  reachableAgents: () => readonly OpenBotAgentName[],
): HookCallbackMatcher {
  return {
    matcher: SEND_TOOL,
    hooks: [
      async (input) => {
        if (input.hook_event_name !== "PostToolUse" || !foundNoAgent(input.tool_response)) return {};
        if (!isDynamicRecord(input.tool_input) || !isString(input.tool_input.to)) return {};
        const target = targetKey(input.tool_input.to);
        const teammates = reachableAgents().filter(
          ({ id, name }) => id !== selfAgentId && (targetKey(id) === target || targetKey(name) === target),
        );
        if (teammates.length === 0) return {};
        const additionalContext = teammateNote(input.tool_input.to.trim(), teammates);
        return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } };
      },
    ],
  };
}
