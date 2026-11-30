import { plannerSlashTaskText } from "@openbot/contracts/planner-quick-add";
import { classifyFailure } from "@openbot/telemetry";
import { toast } from "@openbot/ui";
import { currentText } from "@openbot/ui/text";
import { seedPlannerTask } from "./planner-live";
import { clearPlannerSelection, plannerChatKey, plannerSelection } from "./planner-selection";

/**
 * Fork (docs/fork/FEATURES.md #150): `/task` from the composer and "Make task" from the message menu. Both go
 * straight to the planner (`plannerSlash.quickTask`): no message is sent and no model runs. The selected
 * messages of that chat ride along as the task's context.
 */

export interface SlashTaskTarget {
  agentId: string;
  serverId: string;
  /** The side thread's task id, or null for the agent's own chat. */
  agentTaskId: string | null;
}

/** `/task …` typed on this computer goes to the planner; anything else (or a remote chat) is sent as usual. */
export function slashTaskApplies(text: string, target: SlashTaskTarget | undefined): boolean {
  return target?.serverId === "local" && plannerSlashTaskText(text) !== null && Boolean(window.openbot?.plannerSlash);
}

async function quickTask(
  target: SlashTaskTarget,
  text: string,
  messageIds: string[],
  replyToMessageId?: string | null,
) {
  const key = plannerChatKey(target.agentId, target.agentTaskId);
  const selected = [...plannerSelection(key)];
  try {
    const result = await window.openbot.plannerSlash.quickTask({
      agentId: target.agentId,
      agentTaskId: target.agentTaskId,
      text,
      replyToMessageId: replyToMessageId ?? null,
      messageIds: [...new Set([...selected, ...messageIds])],
    });
    seedPlannerTask(result.task);
    clearPlannerSelection(key);
    return true;
  } catch (error) {
    const { t, errorMessage } = currentText();
    toast.error(t("app.plannerTask.failed"), {
      description: errorMessage(error, t("app.plannerTask.failed")),
      report: { operation: "other", source: "action", cause_code: classifyFailure(error) },
    });
    return false;
  }
}

/** Run a composer `/task` line. Returns false when the text is no `/task` (send it as usual). */
export function runSlashTask(
  target: SlashTaskTarget,
  composerText: string,
  replyToMessageId?: string | null,
): Promise<boolean> | null {
  const text = plannerSlashTaskText(composerText);
  if (text === null) return null;
  return quickTask(target, text, [], replyToMessageId);
}

/** Message menu › Make task: the message (and any selected ones) become a task. */
export function makeTaskFromMessage(target: SlashTaskTarget, messageId: string): Promise<boolean> {
  return quickTask(target, "", [messageId]);
}

type ThreadSend = (text: string, attachmentDraftIds: string[], replyToMessageId?: string | null) => Promise<boolean>;

/** A thread's send, with `/task` lines going to the planner instead (no attachments: those are sent as usual). */
export function withSlashTask(
  threads: { onSend: ThreadSend } | undefined,
  target: () => SlashTaskTarget | undefined,
): { onSend: ThreadSend } {
  return {
    onSend: (text, attachmentDraftIds, replyToMessageId) => {
      const current = target();
      if (current && attachmentDraftIds.length === 0 && slashTaskApplies(text, current)) {
        const run = runSlashTask(current, text, replyToMessageId);
        if (run) return run;
      }
      return threads ? threads.onSend(text, attachmentDraftIds, replyToMessageId) : Promise.resolve(false);
    },
  };
}
