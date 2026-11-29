// Fork perf harness: builds the fake profile at 1x or 3x of Elias's data, signs in a local fake account
// once, and keeps the result as a template that every run restores.
//
//   bun scripts/fork/perf/seed.ts --scale=1x [--force]
//   bun scripts/fork/perf/seed.ts --scale=3x [--force]
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AttachmentSummary, ConversationMessage, SidebarLayoutAction } from "@openbot/contracts/ipc";
import { AVATAR_HUES } from "@openbot/contracts/ipc";
import { createOpenBotLogger } from "@openbot/logging";
import { type AgentPlan, type ChatPlan, type DataPlan, dataPlan } from "./data-shape";
import {
  assistantReply,
  commentary,
  type DiagramSize,
  Random,
  screenshotPng,
  toolCommand,
  userRequest,
} from "./fixtures";
import {
  ACTIVE_HOME,
  ACTIVE_ROOT,
  ACTIVE_USER_DATA,
  acquireHarnessLock,
  assertHarnessPath,
  ensureDirectory,
  SEED_VERSION,
  type SeedScaleName,
  templateRoot,
} from "./paths";

const logger = createOpenBotLogger("perf-seed", (line) => process.stderr.write(`${line}\n`), "info");
const DAY = 24 * 60 * 60_000;
export const PERF_AGENT_MODEL = { provider: "codex", model: "gpt-5.5", reasoningEffort: "low" } as const;
export const MANIFEST_FILE = "perf-seed-manifest.json";

export interface SeedManifest {
  version: number;
  scale: SeedScaleName;
  createdAt: string;
  plan: Omit<DataPlan, "agents"> & { agents: number };
  counts: Record<string, number>;
  signedIn: boolean;
}

function isRunning(userData: string): boolean {
  const lock = join(userData, "SingletonLock");
  try {
    if (!lstatSync(lock).isSymbolicLink()) return true;
    const pid = Number(readlinkSync(lock).match(/-(\d+)$/u)?.[1]);
    if (!pid) return true;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function resetActiveProfile(): void {
  assertHarnessPath(ACTIVE_ROOT);
  if (isRunning(ACTIVE_USER_DATA))
    throw new Error("The perf test app still runs on the active profile. Quit it first.");
  rmSync(ACTIVE_ROOT, { recursive: true, force: true });
}

/** Restores a saved profile (`<dir>/active`) to the active profile with an APFS clone (fast, no extra disk). */
export function restoreProfile(directory: string): void {
  assertHarnessPath(directory);
  if (!existsSync(join(directory, "active"))) throw new Error(`No saved profile in ${directory}.`);
  resetActiveProfile();
  execFileSync("cp", ["-c", "-R", join(directory, "active"), ACTIVE_ROOT]);
}

/** Saves the active profile to `<dir>/active`. */
export function saveProfile(directory: string): void {
  assertHarnessPath(directory);
  rmSync(directory, { recursive: true, force: true });
  ensureDirectory(directory);
  execFileSync("cp", ["-c", "-R", ACTIVE_ROOT, join(directory, "active")]);
}

/** Restores the seed template to the active profile. */
export function restoreTemplate(scale: SeedScaleName): SeedManifest {
  const template = templateRoot(scale);
  const manifestPath = join(template, MANIFEST_FILE);
  if (!existsSync(manifestPath))
    throw new Error(`No ${scale} seed. Run: bun scripts/fork/perf/seed.ts --scale=${scale}`);
  restoreProfile(template);
  return JSON.parse(readFileSync(manifestPath, "utf8"));
}

function saveTemplate(scale: SeedScaleName, manifest: SeedManifest): void {
  const template = templateRoot(scale);
  saveProfile(template);
  writeFileSync(join(template, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
}

// ------------------------------------------------------------------------------------- chat rows

interface TurnShape {
  commentary: number;
  subagents: boolean;
  plan: boolean;
  diagrams: DiagramSize[];
  tables: number;
  code: number;
  longCode: boolean;
  images: number;
  startRow: number;
}

function diagramSize(random: Random): DiagramSize {
  const roll = random.next();
  return roll < 0.3 ? "medium" : roll < 0.8 ? "big" : "huge";
}

function shapeTurns(random: Random, chat: ChatPlan): TurnShape[] {
  const turns: TurnShape[] = [];
  let rows = 0;
  while (rows < chat.rows) {
    const shape: TurnShape = {
      commentary: random.chance(0.15) ? 0 : random.int(1, 11),
      subagents: random.chance(0.22),
      plan: random.chance(0.04),
      diagrams: [],
      tables: 0,
      code: 0,
      longCode: false,
      images: 0,
      startRow: rows,
    };
    rows += 2 + shape.commentary + (shape.subagents ? 1 : 0) + (shape.plan ? 1 : 0);
    turns.push(shape);
  }
  const recentFrom = turns.findIndex((turn) => turn.startRow >= chat.rows - 400);
  const recent = recentFrom < 0 ? 0 : recentFrom;
  const anyTurn = () => random.int(0, turns.length - 1);
  const recentTurn = () => random.int(recent, turns.length - 1);
  const olderTurn = () => (recent > 0 ? random.int(0, recent - 1) : anyTurn());
  for (let index = 0; index < chat.diagrams; index += 1) {
    const turn = turns[index < chat.recentDiagrams ? recentTurn() : olderTurn()];
    turn?.diagrams.push(diagramSize(random));
  }
  for (let index = 0; index < chat.tables; index += 1) {
    const turn = turns[anyTurn()];
    if (turn) turn.tables += 1;
  }
  for (let index = 0; index < chat.codeBlocks; index += 1) {
    const turn = turns[anyTurn()];
    if (!turn) continue;
    turn.code += 1;
    turn.longCode ||= random.chance(0.35);
  }
  for (let index = 0; index < chat.images; index += 1) {
    const turn = turns[anyTurn()];
    if (turn) turn.images += 1;
  }
  return turns;
}

interface ImageStore {
  store(agentId: string, threadId: string, seed: number): Promise<AttachmentSummary>;
}

async function chatMessages(
  random: Random,
  agentId: string,
  threadId: string,
  prefix: string,
  chat: ChatPlan,
  images: ImageStore,
  now: number,
  counts: Record<string, number>,
): Promise<ConversationMessage[]> {
  const turns = shapeTurns(random, chat);
  const messages: ConversationMessage[] = [];
  const start = now - 90 * DAY;
  const step = (90 * DAY - 60 * 60_000) / Math.max(1, chat.rows);
  let clock = start;
  const at = () => {
    clock += step * (0.5 + random.next());
    return new Date(Math.min(clock, now - 60_000)).toISOString();
  };
  for (const [index, turn] of turns.entries()) {
    const turnId = `${prefix}-t${index}`;
    const id = (kind: string, part = 0) => `${prefix}-${index}-${kind}${part}`;
    messages.push({
      id: id("u"),
      author: "user",
      source: "user",
      text: userRequest(random),
      createdAt: at(),
      status: "completed",
    });
    const traceStart = clock;
    const steps: NonNullable<ConversationMessage["trace"]>["steps"] = [];
    for (let part = 0; part < turn.commentary; part += 1) {
      messages.push({
        id: id("c", part),
        turnId,
        author: "assistant",
        itemType: "commentary",
        text: commentary(random),
        createdAt: at(),
        status: "completed",
      });
      counts.toolRows = (counts.toolRows ?? 0) + 1;
    }
    for (let part = 0; part < Math.min(84, turn.commentary * 2 + random.int(0, 4)); part += 1) {
      const started = new Date(traceStart + part * 1_500).toISOString();
      const ended = new Date(traceStart + part * 1_500 + 900).toISOString();
      steps.push(
        random.chance(0.7)
          ? { id: `${turnId}-s${part}`, kind: "tool", command: toolCommand(random), startedAt: started, endedAt: ended }
          : {
              id: `${turnId}-s${part}`,
              kind: "reasoning",
              text: commentary(random).slice(0, 400),
              startedAt: started,
              endedAt: ended,
            },
      );
    }
    if (turn.plan) {
      messages.push({
        id: id("p"),
        turnId,
        author: "assistant",
        itemType: "plan",
        text: "Plan",
        createdAt: at(),
        status: "completed",
        plan: {
          explanation: null,
          steps: Array.from({ length: random.int(3, 7) }, (_, part) => ({
            id: `${turnId}-plan${part}`,
            text: commentary(random).slice(0, 120),
            status: part < 2 ? ("completed" as const) : ("pending" as const),
          })),
        },
      });
    }
    if (turn.subagents) {
      const createdAt = at();
      messages.push({
        id: id("sa"),
        turnId,
        author: "assistant",
        itemType: "subagents",
        text: "Subagents",
        createdAt,
        status: "completed",
        subagents: Array.from({ length: random.int(1, 4) }, (_, part) => ({
          id: `${turnId}-agent${part}`,
          title: commentary(random).slice(0, 80),
          agentType: random.pick(["Explore", "general-purpose", "Plan"]),
          prompt: commentary(random),
          status: "completed" as const,
          startedAt: createdAt,
          endedAt: createdAt,
          steps: Array.from({ length: random.int(3, 12) }, (_, stepIndex) => ({
            id: `${turnId}-agent${part}-s${stepIndex}`,
            kind: random.pick(["read", "search", "command", "thinking", "text"] as const),
            text: toolCommand(random),
          })),
          error: null,
        })),
      });
      counts.subagentRows = (counts.subagentRows ?? 0) + 1;
    }
    const attachments: AttachmentSummary[] = [];
    for (let part = 0; part < turn.images; part += 1) {
      attachments.push(await images.store(agentId, threadId, random.int(1, 2 ** 30)));
    }
    const text = assistantReply(random, {
      diagrams: turn.diagrams,
      tables: turn.tables,
      codeBlocks: turn.code,
      longCode: turn.longCode,
    });
    const createdAt = at();
    messages.push({
      id: id("a"),
      turnId,
      author: "assistant",
      itemType: "agentMessage",
      text,
      createdAt,
      status: "completed",
      trace: {
        startedAt: new Date(traceStart).toISOString(),
        endedAt: createdAt,
        steps,
        tokens: random.int(2_000, 90_000),
        costUsd: 0,
      },
    });
    if (attachments.length > 0) {
      messages.push({
        id: id("img"),
        turnId,
        author: "assistant",
        source: "assistant",
        itemType: "agent_attachment",
        text: "",
        createdAt: at(),
        status: "completed",
        attachments,
      });
    }
    counts.diagrams = (counts.diagrams ?? 0) + turn.diagrams.length;
    counts.tables = (counts.tables ?? 0) + turn.tables;
    counts.codeBlocks = (counts.codeBlocks ?? 0) + turn.code;
    counts.images = (counts.images ?? 0) + turn.images;
  }
  return messages.slice(0, Math.max(chat.rows, messages.length));
}

// ----------------------------------------------------------------------------------------- seed

export interface SeededDatabase {
  counts: Record<string, number>;
  /** The newest message of each main chat, to mark the chats read once. */
  lastMessageIds: Record<string, string>;
}

export async function buildSeedDatabase(plan: DataPlan): Promise<SeededDatabase> {
  resetActiveProfile();
  ensureDirectory(ACTIVE_USER_DATA);
  ensureDirectory(ACTIVE_HOME);
  const { OpenBotDatabase } = await import("../../../src/backend/openbot-database");
  const { AgentStore } = await import("../../../src/backend/agent-store");
  const { MailboxStore } = await import("../../../src/backend/mailbox-store");
  const { AgentThreadStore } = await import("../../../src/backend/agent-threads/agent-thread-store");
  const { SidebarLayoutStore } = await import("../../../src/backend/sidebar-layout-store");
  const { runCauseEffect } = await import("../../../src/backend/effect-boundary");
  const { writeSetupState } = await import("../../../src/main/setup-store");
  const { seedScale, NO_SCALE } = await import("../../seed-dev-scale");
  const { writeWindowState } = await import("./launch");

  const database = new OpenBotDatabase(ACTIVE_USER_DATA);
  const agentStore = new AgentStore(ACTIVE_USER_DATA, ACTIVE_HOME, database);
  await runCauseEffect(agentStore.initialize());
  const mailbox = new MailboxStore(ACTIVE_USER_DATA, agentStore.sharedRoot, agentStore.database);
  await runCauseEffect(mailbox.initialize());
  const threads = new AgentThreadStore(agentStore.database);
  const counts: Record<string, number> = {};
  const lastMessageIds: Record<string, string> = {};
  const now = Date.now();
  const sizes = [
    [1600, 1000],
    [1280, 800],
    [2400, 1500],
    [900, 1600],
  ] as const;
  const images: ImageStore = {
    store: async (agentId, threadId, seed) => {
      const [width, height] = sizes[seed % sizes.length] ?? [1280, 800];
      return runCauseEffect(
        mailbox.storeGeneratedAttachment({
          name: `screenshot-${seed}.png`,
          mimeType: "image/png",
          bytes: screenshotPng(width, height, seed),
          ownerAgentId: agentId,
          ownerThreadId: threadId,
        }),
      );
    },
  };
  try {
    for (const [index, agent] of plan.agents.entries()) {
      const started = Date.now();
      await seedAgent(agent, index);
      logger.info(`${agent.name}: ${agent.chat.rows} rows in ${Math.round((Date.now() - started) / 1000)} s`);
    }
    await seedScale({
      agentStore,
      mailbox,
      scale: { ...NO_SCALE, channels: plan.channels, channelMessages: plan.channelMessages },
      agentModel: PERF_AGENT_MODEL,
      channelMembers: plan.agents.slice(0, 3).map((agent) => agent.id),
      now,
      transferDirectories: [],
    });
    counts.channels = plan.channels;
    counts.channelMessages = plan.channels * plan.channelMessages;
    const layout = new SidebarLayoutStore(join(ACTIVE_USER_DATA, "openbot-sidebar-layout-v1.json"));
    await runCauseEffect(layout.initialize());
    const ids = new Set(plan.agents.map((agent) => agent.id));
    const sectionIds: string[] = [];
    for (const name of plan.sections) {
      const snapshot = await runCauseEffect(layout.mutate({ type: "create", name } satisfies SidebarLayoutAction, ids));
      const section = snapshot.sections.find((candidate) => candidate.name === name);
      if (!section) throw new Error(`Section ${name} was not created.`);
      sectionIds.push(section.id);
    }
    for (const agent of plan.agents) {
      if (agent.section === null) continue;
      await runCauseEffect(
        layout.mutate({ type: "assign", agentId: agent.id, sectionId: sectionIds[agent.section] ?? null }, ids),
      );
    }
    counts.sections = plan.sections.length;
    await runCauseEffect(
      writeSetupState(join(ACTIVE_USER_DATA, "openbot-setup-v2.json"), {
        preferredProvider: "codex",
        preferredModel: null,
      }),
    );
    writeWindowState(ACTIVE_USER_DATA);
  } finally {
    agentStore.database.close();
  }
  return { counts, lastMessageIds };

  async function seedAgent(agent: AgentPlan, index: number): Promise<void> {
    await runCauseEffect(agentStore.getOrCreate(agent.id, agent.name, "Perf test agent"));
    await runCauseEffect(
      agentStore.updateAgent({
        agentId: agent.id,
        name: agent.name,
        title: "Perf test agent",
        description: "Fake agent with a generated chat for the UI perf harness.",
        provider: PERF_AGENT_MODEL.provider,
        model: PERF_AGENT_MODEL.model,
        reasoningEffort: PERF_AGENT_MODEL.reasoningEffort,
        avatarSeed: agent.id,
        avatarHue: AVATAR_HUES[index % AVATAR_HUES.length] ?? null,
      }),
    );
    const threadId = await runCauseEffect(agentStore.ensureThreadId(agent.id));
    const random = new Random(1_000 + index);
    const messages = await chatMessages(random, agent.id, threadId, agent.id, agent.chat, images, now, counts);
    agentStore.database.persistConversation(
      { agentId: agent.id, threadId, activeTurnId: null, revision: 0, messages },
      "dev-seed.created",
      { perfSeed: SEED_VERSION },
      `perf-seed:${agent.id}`,
    );
    const last = messages[messages.length - 1];
    if (last) lastMessageIds[agent.id] = last.id;
    counts.agents = (counts.agents ?? 0) + 1;
    counts.rows = (counts.rows ?? 0) + messages.length;
    counts.biggestChat = Math.max(counts.biggestChat ?? 0, messages.length);
    for (const [part, rows] of agent.chat.sideThreads.entries()) {
      const thread = threads.create({
        agentId: agent.id,
        origin: "user",
        title: `Side thread ${part + 1}`,
        titleSource: "auto",
      });
      const side: ChatPlan = {
        rows,
        diagrams: Math.round(agent.chat.diagrams / 20),
        recentDiagrams: Math.round(agent.chat.recentDiagrams / 10),
        tables: Math.round(agent.chat.tables / 20),
        codeBlocks: Math.round(agent.chat.codeBlocks / 20),
        images: 0,
        sideThreads: [],
      };
      const sideMessages = await chatMessages(
        random,
        agent.id,
        thread.threadId,
        `${agent.id}-side${part}`,
        side,
        images,
        now,
        counts,
      );
      agentStore.database.persistConversation(
        { agentId: agent.id, threadId: thread.threadId, activeTurnId: null, revision: 0, messages: sideMessages },
        "dev-seed.created",
        { perfSeed: SEED_VERSION },
        `perf-seed:${thread.threadId}`,
      );
      counts.sideThreads = (counts.sideThreads ?? 0) + 1;
      counts.rows += sideMessages.length;
    }
  }
}

function argument(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

export function parseScale(raw: string | undefined): SeedScaleName {
  if (raw === undefined || raw === "1x" || raw === "1") return "1x";
  if (raw === "3x" || raw === "3") return "3x";
  if (raw === "smoke") return "smoke";
  throw new Error(`--scale must be 1x, 3x or smoke, not ${raw}.`);
}

export async function seed(scale: SeedScaleName, force: boolean): Promise<void> {
  if (!force && existsSync(join(templateRoot(scale), MANIFEST_FILE))) {
    logger.info(`${scale} seed v${SEED_VERSION} exists (${templateRoot(scale)}). Pass --force to rebuild it.`);
    return;
  }
  const plan = dataPlan(scale);
  const started = Date.now();
  const { counts, lastMessageIds } = await buildSeedDatabase(plan);
  logger.info(`database seeded in ${Math.round((Date.now() - started) / 1000)} s: ${JSON.stringify(counts)}`);
  const { signInOnce } = await import("./warmup");
  const signedIn = await signInOnce(plan, lastMessageIds);
  const { agents, ...rest } = plan;
  saveTemplate(scale, {
    version: SEED_VERSION,
    scale,
    createdAt: new Date().toISOString(),
    plan: { ...rest, agents: agents.length },
    counts,
    signedIn,
  });
  logger.info(`template saved: ${templateRoot(scale)}`);
}

if (import.meta.main) {
  const release = acquireHarnessLock("seed.ts");
  try {
    await seed(parseScale(argument("scale")), process.argv.includes("--force"));
  } finally {
    release();
  }
  process.exit(0);
}
