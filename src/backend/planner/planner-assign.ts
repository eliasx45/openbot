import type { PlannerAssignment } from "@openbot/contracts/planner";

/**
 * Fork (docs/fork/FEATURES.md #150): the best-fit bot for a task (Elias, 29 Nov 2026: "auto-assign, matched on
 * the agent's title and description"). Deterministic and local: words of the task (title, tags, context) are
 * matched against each agent's name, title and description, rarer words count more (IDF over the agents),
 * the title counts most. No match: the chat's own bot takes it.
 */

interface PlannerAssignCandidate {
  id: string;
  name: string;
  title?: string | null;
  description?: string | null;
}

export interface PlannerAssignInput {
  title: string;
  tags?: readonly string[];
  context?: string;
  agents: readonly PlannerAssignCandidate[];
  /** The bot of the chat the task came from: the fallback, and the winner of a tie. */
  chatAgentId?: string | null;
  at: string;
}

const STOP_WORDS = new Set(
  (
    "a an and are as at be but by can do does for from get got has have how i if in into is it its just let me my " +
    "need needs new no not now of off on or our out please so some than that the their them then there these this " +
    "to too up us was we what when where which who why will with you your fix make do task todo tmr tomorrow today " +
    "agent bot assistant helps help works work"
  ).split(" "),
);

/** Lowercase word stems of 3 letters or more, without the common English endings. */
function plannerAssignWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/gu, "")
    .split(/[^\p{L}\p{N}]+/u);
  const stems: string[] = [];
  for (const word of words) {
    if (word.length < 3 || STOP_WORDS.has(word) || /^\d+$/u.test(word)) continue;
    stems.push(stem(word));
  }
  return stems;
}

function stem(word: string): string {
  for (const ending of ["ations", "ation", "ings", "ing", "ers", "er", "ies", "es", "ed", "ly", "s"]) {
    if (word.length - ending.length >= 3 && word.endsWith(ending))
      return ending === "ies" ? `${word.slice(0, -3)}y` : word.slice(0, -ending.length);
  }
  return word;
}

interface AgentWords {
  agent: PlannerAssignCandidate;
  name: Set<string>;
  title: Set<string>;
  description: Set<string>;
}

function matches(words: Set<string>, word: string): boolean {
  if (words.has(word)) return true;
  if (word.length < 4) return false;
  for (const candidate of words)
    if (candidate.length >= 4 && (candidate.startsWith(word) || word.startsWith(candidate))) return true;
  return false;
}

export function pickPlannerAssignee(input: PlannerAssignInput): PlannerAssignment | null {
  const agents: AgentWords[] = input.agents.map((agent) => ({
    agent,
    name: new Set(plannerAssignWords(agent.name)),
    title: new Set(plannerAssignWords(agent.title ?? "")),
    description: new Set(plannerAssignWords(agent.description ?? "")),
  }));
  if (agents.length === 0) return null;
  const titleWords = plannerAssignWords(`${input.title} ${(input.tags ?? []).join(" ")}`);
  const contextWords = plannerAssignWords((input.context ?? "").slice(0, 4_000));
  const weights = new Map<string, number>();
  for (const word of titleWords) weights.set(word, Math.max(weights.get(word) ?? 0, 1));
  for (const word of contextWords) weights.set(word, Math.max(weights.get(word) ?? 0, 0.35));
  const idfs = new Map<string, number>();
  for (const word of weights.keys()) {
    const holders = agents.filter(
      (other) => matches(other.title, word) || matches(other.description, word) || matches(other.name, word),
    ).length;
    if (holders > 0) idfs.set(word, Math.log(1 + agents.length / holders));
  }
  const scored = agents.map((entry) => {
    let score = 0;
    const hits: string[] = [];
    for (const [word, weight] of weights) {
      const idf = idfs.get(word);
      if (idf === undefined) continue;
      const field = matches(entry.title, word)
        ? 3
        : matches(entry.name, word)
          ? 2
          : matches(entry.description, word)
            ? 1
            : 0;
      if (field === 0) continue;
      score += field * weight * idf;
      if (hits.length < 4) hits.push(word);
    }
    return { entry, score: Math.round(score * 100) / 100, hits };
  });
  scored.sort(
    (left, right) =>
      right.score - left.score ||
      Number(right.entry.agent.id === input.chatAgentId) - Number(left.entry.agent.id === input.chatAgentId) ||
      left.entry.agent.name.localeCompare(right.entry.agent.name),
  );
  const candidates = scored.slice(0, 5).map(({ entry, score }) => ({ agentId: entry.agent.id, score }));
  const best = scored[0];
  if (!best || best.score <= 0) {
    const chat = input.chatAgentId ? agents.find((entry) => entry.agent.id === input.chatAgentId) : undefined;
    if (!chat) return null;
    return {
      agentId: chat.agent.id,
      method: "chat",
      reason: `No bot's title or description matches this task, so ${chat.agent.name} (this chat's bot) takes it.`,
      score: 0,
      candidates,
      at: input.at,
    };
  }
  const where = matches(best.entry.title, best.hits[0] ?? "")
    ? `title "${best.entry.agent.title}"`
    : matches(best.entry.name, best.hits[0] ?? "")
      ? "name"
      : "description";
  const runnerUp = scored[1];
  return {
    agentId: best.entry.agent.id,
    method: "auto",
    reason:
      `Best fit: ${best.hits.map((word) => `"${word}"`).join(", ")} match ${best.entry.agent.name}'s ${where}` +
      (runnerUp && runnerUp.score > 0
        ? ` (score ${best.score}, next ${runnerUp.entry.agent.name} ${runnerUp.score}).`
        : "."),
    score: best.score,
    candidates,
    at: input.at,
  };
}
