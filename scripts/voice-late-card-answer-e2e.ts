import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { assertMutationAllowed, connectToDevApp } from "./dev-automation/cdp-client";
import { readDevInstanceRecords } from "./dev-automation/instance-registry";

const OUT = resolve(import.meta.dirname, "../.openbot-build/voice-late-card-answer");
const SERVER_ID = "local";
const THREAD_ID = "voice-late-card-answer-e2e-thread";

interface Step {
  do: "speak" | "type" | "agent" | "answer" | "say-answer" | "reopen" | "interrupt" | "end";
  turn?: string;
  continues?: "completed" | "interrupted";
}

interface Case {
  name: string;
  steps: Step[];
  read: string[];
}

const CASES: Case[] = [
  {
    name: "late card answer is read once",
    steps: [
      { do: "speak", turn: "a" },
      { do: "answer", turn: "a" },
      { do: "type", turn: "late" },
      { do: "type", turn: "typed" },
    ],
    read: ["a", "late"],
  },
  {
    name: "typed message stays silent",
    steps: [
      { do: "speak", turn: "a" },
      { do: "type", turn: "typed" },
    ],
    read: ["a"],
  },
  {
    name: "card of a typed turn stays silent",
    steps: [
      { do: "speak", turn: "a" },
      { do: "type", turn: "typed" },
      { do: "answer", turn: "typed" },
      { do: "type", turn: "late" },
    ],
    read: ["a"],
  },
  {
    name: "card answered after a later spoken turn is read",
    steps: [
      { do: "speak", turn: "a" },
      { do: "speak", turn: "b" },
      { do: "answer", turn: "a" },
      { do: "type", turn: "late" },
    ],
    read: ["a", "b", "late"],
  },
  {
    name: "card answered after an interrupted reading is read",
    steps: [{ do: "speak", turn: "a" }, { do: "interrupt" }, { do: "answer", turn: "a" }, { do: "type", turn: "late" }],
    read: ["a", "late"],
  },
  {
    name: "second late card of the late answer turn is read",
    steps: [
      { do: "speak", turn: "a" },
      { do: "answer", turn: "a" },
      { do: "type", turn: "late" },
      { do: "answer", turn: "late" },
      { do: "type", turn: "late2" },
    ],
    read: ["a", "late", "late2"],
  },
  {
    name: "late answer that continues in a second turn is read once",
    steps: [
      { do: "speak", turn: "a" },
      { do: "answer", turn: "a" },
      { do: "type", turn: "part", continues: "completed" },
      { do: "type", turn: "late" },
      { do: "type", turn: "typed" },
    ],
    read: ["a", "late"],
  },
  {
    name: "late answer that continues after an interrupted turn is read once",
    steps: [
      { do: "speak", turn: "a" },
      { do: "answer", turn: "a" },
      { do: "type", turn: "part", continues: "interrupted" },
      { do: "type", turn: "late" },
      { do: "type", turn: "typed" },
    ],
    read: ["a", "late"],
  },
  {
    name: "typed message after a card that opened again stays silent",
    steps: [
      { do: "speak", turn: "a" },
      { do: "answer", turn: "a" },
      { do: "reopen", turn: "a" },
      { do: "type", turn: "typed" },
    ],
    read: ["a"],
  },
  {
    name: "card answered after the conversation ended stays silent",
    steps: [{ do: "speak", turn: "a" }, { do: "end" }, { do: "answer", turn: "a" }, { do: "type", turn: "late" }],
    read: ["a"],
  },
  {
    name: "late card answered by voice is read once",
    steps: [
      { do: "speak", turn: "a" },
      { do: "say-answer", turn: "a" },
      { do: "type", turn: "late" },
      { do: "type", turn: "typed" },
    ],
    read: ["a", "late"],
  },
  {
    name: "late voice answer that continues after an interrupted turn is read once",
    steps: [
      { do: "speak", turn: "a" },
      { do: "say-answer", turn: "a" },
      { do: "type", turn: "part", continues: "interrupted" },
      { do: "type", turn: "late" },
      { do: "type", turn: "typed" },
    ],
    read: ["a", "late"],
  },
  {
    name: "late card after a late voice answer is read",
    steps: [
      { do: "speak", turn: "a" },
      { do: "say-answer", turn: "a" },
      { do: "type", turn: "late" },
      { do: "answer", turn: "late" },
      { do: "type", turn: "late2" },
    ],
    read: ["a", "late", "late2"],
  },
  {
    name: "agent-started turn is still read",
    steps: [
      { do: "speak", turn: "a" },
      { do: "agent", turn: "own" },
    ],
    read: ["a", "own"],
  },
];

const record = readDevInstanceRecords().find(
  (entry) => resolve(entry.projectRoot) === resolve(process.cwd()) && entry.service === "app",
);
assert.ok(record, "Start `bun run dev` for this worktree first.");
assertMutationAllowed({
  command: "voice-late-card-answer-e2e",
  allowMutations: process.argv.includes("--allow-mutations"),
  instanceNamed: true,
  target: record.instanceId,
});

const logger = createOpenBotLogger("voice-late-card-answer-e2e");
const session = await connectToDevApp(record.remoteDebuggingPort, logger, {
  expectedRendererPort: record.rendererPort,
  ownerPid: record.pid,
});
const page = session.page;

const results = await page.evaluate(
  async ({ cases, serverId, threadId }) => {
    const moduleOf = (path: string) => import(new URL(path, location.origin).href);
    const speech = await moduleOf("/src/features/speech/speech-replies.ts");
    const outcomes = [];
    for (const [index, test] of cases.entries()) {
      const agentId = `voice-late-card-answer-e2e-${index}`;
      const agent = { serverId, agentId };
      const read: string[] = [];
      let ending = "";
      const stop = speech.onDictatedReplyEnd((who: { agentId: string }) => {
        if (who.agentId === agentId && ending) read.push(ending);
      });
      const isMainThread = () => true;
      const turn = async (turnId = "", origin: "user" | "unknown", continues?: string) => {
        speech.readDictatedReplies({ type: "turn-started", agentId, threadId, turnId, origin }, serverId, isMainThread);
        ending = turnId;
        speech.readDictatedReplies(
          {
            type: "turn-completed",
            agentId,
            threadId,
            turnId,
            status: continues ?? "completed",
            ...(continues ? { continues: true } : {}),
          },
          serverId,
          isMainThread,
        );
        const deadline = performance.now() + (test.read.includes(turnId) ? 10_000 : 200);
        while (!read.includes(turnId) && performance.now() < deadline)
          await new Promise((done) => setTimeout(done, 20));
        ending = "";
      };
      for (const step of test.steps) {
        if (step.do === "speak") {
          speech.noteDictatedMessage(agent, "Sign in to the site for me.", { always: true });
          await turn(step.turn, "user");
        } else if (step.do === "type") await turn(step.turn, "user", step.continues);
        else if (step.do === "agent") await turn(step.turn, "unknown");
        else if (step.do === "answer") speech.noteLateCardAnswer(agent, step.turn);
        else if (step.do === "say-answer") {
          speech.noteDictatedMessage(agent, "The second one.", { always: true });
          speech.noteLateCardAnswer(agent, step.turn);
          if (speech.claimDictatedSend(agent)) speech.forgetDictatedMessage(agent);
        } else if (step.do === "reopen")
          speech.readDictatedReplies(
            { type: "browser-takeover-requested", request: { agentId, threadId, turnId: step.turn } },
            serverId,
            isMainThread,
          );
        else {
          speech.dropDictatedReply(agent);
          if (step.do === "end") speech.forgetVoiceTurns(agent);
        }
      }
      speech.dropDictatedReply(agent);
      speech.forgetVoiceTurns?.(agent);
      stop();
      outcomes.push({ name: test.name, read, expected: test.read });
    }
    return { outcomes };
  },
  { cases: CASES, serverId: SERVER_ID, threadId: THREAD_ID },
);

const checks = results.outcomes.map((outcome) => ({
  ...outcome,
  passed: JSON.stringify(outcome.read) === JSON.stringify(outcome.expected),
}));
mkdirSync(OUT, { recursive: true });
const reportPath = resolve(OUT, "report.json");
writeFileSync(reportPath, `${JSON.stringify({ checks }, null, 2)}\n`);
await session.close();
for (const check of checks) logger.info(`${check.passed ? "PASS" : "FAIL"} ${check.name}`, { ...check });
logger.info("Report written.", { reportPath });
assert.ok(
  checks.every((check) => check.passed),
  "A voice late card answer check failed.",
);
