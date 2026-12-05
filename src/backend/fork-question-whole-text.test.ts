// Fork (docs/fork/FEATURES.md #100) with upstream #18249: the runtime snapshot cuts a long question with
// `markdownPreviewSource` (a cut ends with "…"), and the client puts the whole text back from the card it
// already holds. The "…" must not stop that: a long question card stays whole live and after a reload.
import { AGENT_RUNTIME_TEXT_LIMIT, type AgentPromptQuestion } from "@openbot/contracts/ipc";
import { keepWholePrompts, withWholePromptText } from "@openbot/team-client/runtime-attention";
import { describe, expect, it } from "vitest";
import { compactRuntimeQuestion } from "./agent/runtime-snapshot";

const LONG_QUESTION = `Which of these plans should I follow for the release? ${"The first plan ships the new sidebar, keeps the old settings page and moves the queue panel. ".repeat(4)}Third item: wait.`;
const LONG_DETAIL = `**Context:** ${"The team asked for a short answer, and the build is ready to go. ".repeat(4)}`;

function question(text: string, detail?: string): AgentPromptQuestion {
  return {
    id: "q1",
    header: "Plan",
    question: text,
    ...(detail === undefined ? {} : { detail }),
    isSecret: false,
    options: null,
  };
}

function prompt(questions: AgentPromptQuestion[]) {
  return { agentId: "agent-1", threadId: "thread-1", turnId: "turn-1", requestId: "request-1", questions };
}

describe("a long question card keeps its whole text", () => {
  it("cuts the snapshot copy with an ellipsis", () => {
    expect(LONG_QUESTION.length).toBeGreaterThan(AGENT_RUNTIME_TEXT_LIMIT);
    const cut = compactRuntimeQuestion(question(LONG_QUESTION, LONG_DETAIL));
    expect(cut.question.endsWith("…")).toBe(true);
    expect(cut.question.length).toBeLessThanOrEqual(AGENT_RUNTIME_TEXT_LIMIT);
  });

  it("puts the whole question and detail back over the cut snapshot copy", () => {
    const whole = question(LONG_QUESTION, LONG_DETAIL);
    const cut = prompt([compactRuntimeQuestion(whole)]);
    const restored = withWholePromptText(cut, [whole]);
    expect(restored.questions[0]?.question).toBe(LONG_QUESTION);
    expect(restored.questions[0]?.detail).toBe(LONG_DETAIL);
    expect(keepWholePrompts([prompt([whole])], [cut])[0]?.questions[0]?.question).toBe(LONG_QUESTION);
  });

  it("keeps the cut when the held text is another question", () => {
    const cut = prompt([compactRuntimeQuestion(question(LONG_QUESTION))]);
    const other = question(`Something else entirely. ${LONG_QUESTION}`);
    expect(withWholePromptText(cut, [other]).questions[0]?.question).toBe(cut.questions[0]?.question);
  });
});
