import { CHAT_VISUAL_ITEM_TYPE_PREFIX } from "@openbot/contracts/chat-visual";
import { claudeAsideNotesWithLaterNote, isNarrationItemId } from "@openbot/contracts/conversation-narration";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_WELCOME_ITEM_TYPE,
  type AgentSummary,
  type AskSideQuestionInput,
  CHANNEL_RESUME_ITEM_TYPE,
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationMessage,
  type ConversationTraceStep,
  type HostSharedInstructions,
  ROUTINE_QUIET_ANSWER_ITEM_TYPE,
} from "@openbot/contracts/ipc";
import { instructionsFileSection, sharedInstructionsSection, tagSafe } from "./developer-instructions";
import { openBotSideQuestionPersonality } from "./openbot-personality";
import type { PromptInstructionsFile } from "./workspace-instructions";

export const SIDE_QUESTION_CHAT_MESSAGES = 60;
export const SIDE_QUESTION_PROGRESS_STEPS = 30;
const MESSAGE_CHARACTERS = INPUT_LIMITS.sideQuestionEarlierText;
const CHAT_CHARACTERS = 60_000;
const EARLIER_CHARACTERS = 60_000;
const PROGRESS_NOTE_LIMIT = 20;
const PROGRESS_NOTE_CHARACTERS = 600;
const PROGRESS_COMMAND_CHARACTERS = 200;
const WAITING_MESSAGE_LIMIT = 10;
const WAITING_MESSAGE_CHARACTERS = 200;

export interface RunningTurnProgress {
  turnId: string;
  toolSteps: readonly ConversationTraceStep[];
}

export function promptJson(value: unknown): string {
  return tagSafe(JSON.stringify(value));
}

function chatMessage(message: ConversationMessage): boolean {
  return (
    (message.author === "user" || message.author === "assistant" || message.author === "agent") &&
    message.text.trim().length > 0 &&
    message.itemType !== "commentary" &&
    message.itemType !== "question_prompt" &&
    message.itemType !== "agent_attachment" &&
    message.itemType !== AGENT_WELCOME_ITEM_TYPE &&
    message.itemType !== CHANNEL_RESUME_ITEM_TYPE &&
    !message.itemType?.startsWith(CHAT_VISUAL_ITEM_TYPE_PREFIX) &&
    message.itemType !== CONVERSATION_PLAN_ITEM_TYPE &&
    message.itemType !== CONVERSATION_SUBAGENTS_ITEM_TYPE &&
    message.itemType !== ROUTINE_QUIET_ANSWER_ITEM_TYPE
  );
}

export function chatTranscript(
  agent: Pick<AgentSummary, "name">,
  messages: readonly ConversationMessage[],
  { budget = CHAT_CHARACTERS, routineSender }: { budget?: number; routineSender?: string } = {},
) {
  const entries: { from: string; text: string }[] = [];
  let characters = 0;
  for (const message of [...messages].filter(chatMessage).reverse()) {
    const text = message.text.slice(0, MESSAGE_CHARACTERS);
    if (characters + text.length > budget) break;
    characters += text.length;
    const from =
      message.author === "user"
        ? routineSender && (message.source === "routine" || message.itemType === "routine")
          ? routineSender
          : (message.senderMember?.name ?? "User")
        : message.senderAgentId
          ? "Another agent"
          : agent.name;
    entries.push({ from, text });
  }
  return entries.reverse();
}

function earlierTurns(input: AskSideQuestionInput) {
  const turns: AskSideQuestionInput["earlier"] = [];
  let characters = 0;
  for (const turn of [...input.earlier].reverse()) {
    const question = turn.question.slice(0, MESSAGE_CHARACTERS);
    const answer = turn.answer.slice(0, MESSAGE_CHARACTERS);
    if (characters + question.length + answer.length > EARLIER_CHARACTERS) break;
    characters += question.length + answer.length;
    turns.push({ question, answer });
  }
  return turns.reverse();
}

function progressNotes(
  agent: Pick<AgentSummary, "provider">,
  messages: readonly ConversationMessage[],
  turnId: string,
): ConversationMessage[] {
  const commentary = messages.filter(
    (message) =>
      message.turnId === turnId &&
      message.author === "assistant" &&
      message.itemType === "commentary" &&
      message.text.trim().length > 0,
  );
  const asides = claudeAsideNotesWithLaterNote(commentary.map((note) => note.id));
  return commentary.filter((note) => isNarrationItemId(note.id, agent.provider) || asides.has(note.id));
}

function commandStart(command: string): string {
  const start = command.split("\n", 1).join("").slice(0, PROGRESS_COMMAND_CHARACTERS).trimEnd();
  return start.length < command.trimEnd().length ? `${start} …` : start;
}

function progressStep(step: ConversationTraceStep) {
  return {
    step: step.text ?? step.toolName ?? "Tool step",
    ...(step.command === undefined ? {} : { command: commandStart(step.command) }),
    state: step.endedAt === null ? "running" : step.failed ? "failed" : "done",
  };
}

function currentWorkSection(
  agent: Pick<AgentSummary, "provider">,
  messages: readonly ConversationMessage[],
  running: RunningTurnProgress | null,
): string[] {
  if (!running) return [];
  const notes = progressNotes(agent, messages, running.turnId);
  const waiting = messages.filter((message) => message.delivery?.status === "queued" && message.text.trim().length > 0);
  return [
    "You are at work in this chat right now. This is your progress so far, oldest first; it is not a final answer, and older entries can be missing. You did not start the messages in notStartedYet:",
    "<current_work>",
    promptJson({
      working: true,
      notes: notes.slice(-PROGRESS_NOTE_LIMIT).map((note) => note.text.trim().slice(0, PROGRESS_NOTE_CHARACTERS)),
      steps: running.toolSteps.map(progressStep),
      notStartedYet: waiting
        .slice(0, WAITING_MESSAGE_LIMIT)
        .map((message) => message.text.trim().slice(0, WAITING_MESSAGE_CHARACTERS)),
    }),
    "</current_work>",
  ];
}

export function sideQuestionPrompt(
  agent: AgentSummary,
  messages: readonly ConversationMessage[],
  input: AskSideQuestionInput,
  instructionsFile?: PromptInstructionsFile | null,
  sharedInstructions?: HostSharedInstructions,
  running: RunningTurnProgress | null = null,
): string {
  const earlier = earlierTurns(input);
  return [
    openBotSideQuestionPersonality(agent.name, agent.title),
    "<agent_profile>",
    promptJson({
      name: agent.name,
      title: agent.title.trim() || "General assistant",
      description: agent.description.trim() || "No additional description configured.",
    }),
    "</agent_profile>",
    ...instructionsFileSection(instructionsFile),
    ...sharedInstructionsSection(sharedInstructions, instructionsFile?.fileName ?? "AGENTS.md"),
    "<chat>",
    promptJson(chatTranscript(agent, messages)),
    "</chat>",
    ...currentWorkSection(agent, messages, running),
    ...(earlier.length > 0 ? ["<earlier_side_questions>", promptJson(earlier), "</earlier_side_questions>"] : []),
    "<side_question>",
    promptJson(input.question),
    "</side_question>",
  ].join("\n");
}
