import type { AgentMessage } from "@openbot/ui/data";
import { createEffect, createMemo, createSignal } from "solid-js";
import { findPromptMessage } from "../../app-message-projection";
import { promptRequestKey } from "./conversation-keys";
import type { ConversationProps } from "./conversation-types";

type Prompt = NonNullable<ConversationProps["prompt"]>;

const RECORD_WAIT_MS = 4_000;

interface PromptSource {
  prompt: () => Prompt | undefined;
  messages: () => readonly AgentMessage[];
  chat: () => string;
  turnRuns: (turnId: string) => boolean;
}

export interface AnsweredPrompt {
  untilRecorded: () => Prompt | undefined;
  answeredHere: () => Prompt | undefined;
  noteAnswer: (prompt: Prompt) => void;
  dropAnswer: (prompt: Prompt) => void;
}

interface ShownPrompt {
  prompt: Prompt;
  chat: string;
  closed: boolean;
}

const samePrompt = (left: Prompt, right: Prompt): boolean =>
  promptRequestKey(left.turnId, left.requestId) === promptRequestKey(right.turnId, right.requestId);

const recorded = (prompt: Prompt, messages: readonly AgentMessage[]): boolean =>
  Boolean(findPromptMessage(messages, prompt)?.questionPrompt?.resolution);

export function createAnsweredPrompt(source: PromptSource): AnsweredPrompt {
  const [givenUp, setGivenUp] = createSignal<ShownPrompt>();
  const [answered, setAnswered] = createSignal<Prompt>();
  const last = createMemo<ShownPrompt | undefined>((previous) => {
    const prompt = source.prompt();
    const chat = source.chat();
    if (prompt) return { prompt, chat, closed: false };
    if (!previous || previous.chat !== chat || givenUp() === previous) return undefined;
    if (!source.turnRuns(previous.prompt.turnId) || recorded(previous.prompt, source.messages())) return undefined;
    return previous.closed ? previous : { ...previous, closed: true };
  });
  const closed = () => {
    const current = last();
    return current?.closed ? current : undefined;
  };
  createEffect(closed, (shown) => {
    if (!shown) return;
    const timer = window.setTimeout(() => setGivenUp(shown), RECORD_WAIT_MS);
    return () => window.clearTimeout(timer);
  });
  return {
    untilRecorded: () => last()?.prompt,
    answeredHere: () => {
      const prompt = closed()?.prompt;
      const answer = answered();
      return prompt && answer && samePrompt(prompt, answer) ? prompt : undefined;
    },
    noteAnswer: (prompt) => setAnswered(prompt),
    dropAnswer: (prompt) => setAnswered((current) => (current && samePrompt(current, prompt) ? undefined : current)),
  };
}
