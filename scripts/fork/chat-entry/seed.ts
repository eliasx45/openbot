import { join } from "node:path";
import {
  type AttachmentSummary,
  AVATAR_HUES,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationMessage,
} from "@openbot/contracts/ipc";
import { AgentStore } from "../../../src/backend/agent-store";
import { runCauseEffect } from "../../../src/backend/effect-boundary";
import { MailboxStore } from "../../../src/backend/mailbox-store";
import { OpenBotDatabase } from "../../../src/backend/openbot-database";
import { developmentUserDataName } from "../../../src/main/development-profile";
import { largePng, NO_SCALE } from "../../seed-dev-scale";
import { seedDevelopmentState } from "../../seed-dev-state";

/** Fork (docs/fork/FEATURES.md #144): five busy chats with every kind of late-sizing content. */
export const BUSY_AGENTS = ["busy-1", "busy-2", "busy-3", "busy-4", "busy-5"] as const;
const BUSY_NAMES = ["Atlas", "Brook", "Cobalt", "Delta", "Ember"];
/** Fork #144: agents for the pill line tests, each with a short history. */
export const PILL_AGENTS = [
  "pills-1",
  "pills-2",
  "pills-3",
  "pills-4",
  "pills-5",
  "pills-6",
  "pills-7",
  "pills-8",
] as const;
const HISTORY = 140;
const MODEL = { provider: "codex", model: "gpt-5.5", reasoningEffort: "low" } as const;

const MERMAID = (index: number) =>
  [
    "```mermaid",
    "flowchart TD",
    `  A[Request ${index}] --> B{Cached?}`,
    "  B -- yes --> C[Send the copy]",
    "  B -- no --> D[Render]",
    "  D --> E[Measure]",
    "  E --> F[Store the size]",
    "  F --> C",
    "```",
  ].join("\n");

const CODE = (index: number) =>
  [
    "```ts",
    `export function step${index}(input: readonly number[]): number {`,
    "  let total = 0;",
    "  for (const value of input) {",
    "    if (value < 0) continue;",
    "    total += value * 2;",
    "  }",
    "  return total;",
    "}",
    "```",
  ].join("\n");

const HTML = (index: number) =>
  [
    "```html",
    "<!doctype html><html><body style='margin:0;font:14px system-ui'>",
    `<div style='padding:16px'><h3>Report ${index}</h3>`,
    "<p>Rows: 1,204. Errors: 3.</p><div style='height:120px;background:linear-gradient(90deg,#4a7,#47a)'></div></div>",
    "</body></html>",
    "```",
  ].join("\n");

function reply(index: number): string {
  const intro = `### Step ${index}\n\nI checked the render path again. The main cost is in \`measure()\`; see [the note](https://example.com/notes/${index}).`;
  switch (index % 7) {
    case 0:
      return `${intro}\n\n${CODE(index)}\n\n- Keep the old path behind the flag.\n- Add a test for the empty case.`;
    case 1:
      return `${intro}\n\n${MERMAID(index)}\n\nThe diagram shows the cache path.`;
    case 2:
      return `${intro}\n\nThe cost of a pass is\n\n$$\nT(n) = \\sum_{i=1}^{n} \\frac{c_i}{2^i} + O(\\log n)\n$$\n\nso $T(n) \\le 2c$ for each pass.`;
    case 3:
      return `${intro}\n\n| Case | Before | After |\n| --- | ---: | ---: |\n| cold | ${100 + index} ms | ${60 + index} ms |\n| warm | 40 ms | 25 ms |`;
    case 4:
      return `${intro}\n\n${HTML(index)}`;
    case 5:
      return `${intro}\n\n${"The measure step reads the row height, stores it under the row key and uses it the next time. ".repeat(4)}`;
    default:
      return `${intro}\n\n${CODE(index)}\n\n${MERMAID(index)}`;
  }
}

function messages(agentId: string, now: number, images: AttachmentSummary[]): ConversationMessage[] {
  const list: ConversationMessage[] = [];
  for (let index = 0; index < HISTORY; index += 1) {
    const createdAt = new Date(now - 2 * 60 * 60_000 - (HISTORY - index) * 60_000).toISOString();
    const turnId = `${agentId}-turn-${Math.floor(index / 2)}`;
    if (index % 2 === 0) {
      list.push({
        id: `${agentId}-${index}`,
        turnId,
        author: "user",
        source: "user",
        text: `Check step ${index} again and tell me what changed.`,
        createdAt,
        status: "completed",
      });
      continue;
    }
    const image = index % 9 === 5 ? images[((index / 9) % images.length) | 0] : undefined;
    if (image) {
      list.push({
        id: `${agentId}-${index}`,
        turnId,
        author: "assistant",
        source: "assistant",
        text: `Here is the chart for step ${index}.`,
        createdAt,
        status: "completed",
        attachments: [image],
      });
      continue;
    }
    if (index % 11 === 7) {
      list.push({
        id: `${agentId}-${index}`,
        turnId,
        author: "assistant",
        source: "assistant",
        itemType: CONVERSATION_SUBAGENTS_ITEM_TYPE,
        text: "",
        createdAt,
        status: "completed",
        subagents: [0, 1].map((child) => ({
          id: `${agentId}-${index}-sub-${child}`,
          title: child === 0 ? "Read the logs" : "Check the tests",
          agentType: null,
          prompt: "Report back.",
          status: "completed",
          startedAt: createdAt,
          endedAt: createdAt,
          steps: [],
          error: null,
        })),
      });
      list.push({
        id: `${agentId}-${index}-answer`,
        turnId,
        author: "assistant",
        source: "assistant",
        text: reply(index),
        createdAt,
        status: "completed",
      });
      continue;
    }
    list.push({
      id: `${agentId}-${index}`,
      turnId,
      author: "assistant",
      source: "assistant",
      text: reply(index),
      createdAt,
      status: "completed",
    });
  }
  return list;
}

export async function seedChatEntryProfile(options: {
  appDataRoot: string;
  homeDirectory: string;
  instanceId: string;
}): Promise<string> {
  await seedDevelopmentState({
    appDataRoot: options.appDataRoot,
    homeDirectory: options.homeDirectory,
    instanceId: options.instanceId,
    agentModel: MODEL,
    scale: NO_SCALE,
  });
  const profile = join(options.appDataRoot, developmentUserDataName("app", options.instanceId));
  const agentStore = new AgentStore(profile, options.homeDirectory, new OpenBotDatabase(profile));
  await runCauseEffect(agentStore.initialize());
  const mailbox = new MailboxStore(profile, agentStore.sharedRoot, agentStore.database);
  await runCauseEffect(mailbox.initialize());
  const now = Date.now();
  try {
    for (const [index, agentId] of BUSY_AGENTS.entries()) {
      const name = BUSY_NAMES[index] ?? agentId;
      await runCauseEffect(agentStore.getOrCreate(agentId, name, "Busy agent"));
      await runCauseEffect(
        agentStore.updateAgent({
          agentId,
          name,
          title: "Busy agent",
          description: "A long chat with diagrams, images, maths and previews.",
          ...MODEL,
          avatarSeed: agentId,
          avatarHue: AVATAR_HUES[(index * 2) % AVATAR_HUES.length] ?? null,
        }),
      );
      const threadId = await runCauseEffect(agentStore.ensureThreadId(agentId));
      const images: AttachmentSummary[] = [];
      for (let image = 0; image < 3; image += 1) {
        images.push(
          await runCauseEffect(
            mailbox.storeGeneratedAttachment({
              name: `chart-${image + 1}.png`,
              mimeType: "image/png",
              bytes: largePng(image === 1 ? 600 : 1_200, image === 1 ? 900 : 700, index * 10 + image + 1),
              ownerAgentId: agentId,
              ownerThreadId: threadId,
            }),
          ),
        );
      }
      agentStore.database.persistConversation(
        { agentId, threadId, activeTurnId: null, revision: 0, messages: messages(agentId, now, images) },
        "dev-seed.created",
        { seedVersion: 1, scaled: true },
        `dev-seed:chat-entry:${agentId}`,
      );
    }
    for (const [index, agentId] of PILL_AGENTS.entries()) {
      const name = `Pills ${index + 1}`;
      await runCauseEffect(agentStore.getOrCreate(agentId, name, "Pill agent"));
      await runCauseEffect(
        agentStore.updateAgent({ agentId, name, title: "Pill agent", ...MODEL, avatarSeed: agentId, avatarHue: null }),
      );
      const threadId = await runCauseEffect(agentStore.ensureThreadId(agentId));
      agentStore.database.persistConversation(
        { agentId, threadId, activeTurnId: null, revision: 0, messages: messages(agentId, now, []).slice(-6) },
        "dev-seed.created",
        { seedVersion: 1, scaled: true },
        `dev-seed:chat-entry:${agentId}`,
      );
    }
  } finally {
    agentStore.database.close();
  }
  return profile;
}
