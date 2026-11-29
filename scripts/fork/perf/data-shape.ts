// Fork perf harness: how big the fake data is. Counts only, measured on 29 Nov 2026 on a read-only
// /tmp copy of the live database (deleted after). No message text was copied.
//
// Measured (1x):
// - 29 agents, 9 sidebar sections, 18 side threads, 4 channels (410 channel messages), 38,115 chat rows.
// - Biggest chats: 7357, 6707, 5179, 3038, 2822, 1330, 1315, 1108, 1077, 777, 680, 603, 593, 558, 538 rows.
// - Mermaid blocks per chat: 89, 47, 25, 24, 13, 12, 12 (230 in all). Block size p50 6 lines / 262 chars,
//   p90 12 lines / 533 chars, max 48 lines / 2478 chars, about 4 emoji each, subgraphs up to 6.
// - Messages with a table: up to 252 per chat. Code fences: up to 93 per chat. Image attachments: up to 516.
// - Row mix: 52% tool/commentary rows (p50 197 chars), 14% final answers (p50 674, p90 1551 chars),
//   8% user messages (p50 84 chars), 2.3% subagent rows, 2% attachment rows, about 8.8 rows per user message.
//   A final answer's trace holds about 14 steps (max 84).
//
// The harness draws bigger diagrams than the median on purpose ("big charts"): 30% medium (1-2 subgraphs),
// 50% big (3-4 subgraphs, 12-24 nodes), 20% huge (5-7 subgraphs, 25-56 nodes).
import type { SeedScaleName } from "./paths";

export interface ChatPlan {
  /** Rows in the chat, about 8.8 per user message. */
  rows: number;
  diagrams: number;
  /** Diagrams placed in the newest 400 rows, so the first screens of the chat are chart-heavy. */
  recentDiagrams: number;
  tables: number;
  codeBlocks: number;
  images: number;
  sideThreads: number[];
}

export interface AgentPlan {
  id: string;
  name: string;
  section: number | null;
  chat: ChatPlan;
  heavy: boolean;
}

export interface DataPlan {
  scale: SeedScaleName;
  sections: string[];
  agents: AgentPlan[];
  channels: number;
  channelMessages: number;
  /** The chat that the scroll, mermaid and live-stream scenarios open. */
  heaviestChartAgentId: string;
  /** The 10 heavy chats the switch scenario cycles through. */
  heavyAgentIds: string[];
  /** The agent whose chat streams live (fake provider), chart-heavy too. */
  streamAgentId: string;
}

const BASE_CHATS: ChatPlan[] = [
  {
    rows: 7400,
    diagrams: 90,
    recentDiagrams: 40,
    tables: 150,
    codeBlocks: 95,
    images: 516,
    sideThreads: [800, 400, 250, 200],
  },
  {
    rows: 6700,
    diagrams: 48,
    recentDiagrams: 30,
    tables: 97,
    codeBlocks: 60,
    images: 454,
    sideThreads: [600, 300, 200],
  },
  {
    rows: 5200,
    diagrams: 14,
    recentDiagrams: 6,
    tables: 252,
    codeBlocks: 27,
    images: 310,
    sideThreads: [500, 250, 120],
  },
  { rows: 3000, diagrams: 24, recentDiagrams: 16, tables: 130, codeBlocks: 25, images: 157, sideThreads: [300, 150] },
  { rows: 2800, diagrams: 0, recentDiagrams: 0, tables: 29, codeBlocks: 1, images: 118, sideThreads: [200] },
  { rows: 1330, diagrams: 26, recentDiagrams: 18, tables: 83, codeBlocks: 27, images: 85, sideThreads: [150] },
  { rows: 1315, diagrams: 12, recentDiagrams: 8, tables: 18, codeBlocks: 13, images: 12, sideThreads: [100] },
  { rows: 1100, diagrams: 0, recentDiagrams: 0, tables: 6, codeBlocks: 0, images: 4, sideThreads: [80] },
  { rows: 1080, diagrams: 12, recentDiagrams: 8, tables: 77, codeBlocks: 12, images: 53, sideThreads: [60] },
  { rows: 780, diagrams: 0, recentDiagrams: 0, tables: 20, codeBlocks: 10, images: 55, sideThreads: [] },
  { rows: 680, diagrams: 1, recentDiagrams: 1, tables: 7, codeBlocks: 3, images: 29, sideThreads: [] },
  { rows: 600, diagrams: 0, recentDiagrams: 0, tables: 3, codeBlocks: 0, images: 3, sideThreads: [] },
  { rows: 590, diagrams: 0, recentDiagrams: 0, tables: 0, codeBlocks: 0, images: 26, sideThreads: [] },
  { rows: 560, diagrams: 0, recentDiagrams: 0, tables: 0, codeBlocks: 0, images: 86, sideThreads: [] },
  { rows: 540, diagrams: 0, recentDiagrams: 0, tables: 2, codeBlocks: 2, images: 45, sideThreads: [] },
];
const SMALL_ROWS = [420, 380, 330, 300, 260, 220, 190, 160, 130, 110, 90, 70, 55, 40];
const HEAVY_CHATS = 10;

const SECTION_NAMES = ["Ops", "Research", "Product", "Clients", "Finance", "Content", "Infra", "Personal", "Lab"];
const AGENT_NAMES = [
  "Atlas",
  "Nova",
  "Gotham",
  "Forge",
  "Scout",
  "Pulse",
  "Echo",
  "Orbit",
  "Quill",
  "Harbor",
  "Vector",
  "Juniper",
  "Lumen",
  "Cobalt",
  "Sable",
  "Tundra",
  "Mosaic",
  "Ember",
  "Rook",
  "Delta",
  "Fable",
  "Indigo",
  "Kestrel",
  "Onyx",
  "Prism",
  "Rune",
  "Tango",
  "Willow",
  "Zephyr",
];

function scaled(plan: ChatPlan, factor: number): ChatPlan {
  return {
    rows: plan.rows * factor,
    diagrams: plan.diagrams * factor,
    recentDiagrams: plan.recentDiagrams,
    tables: plan.tables * factor,
    codeBlocks: plan.codeBlocks * factor,
    images: plan.images * factor,
    sideThreads: plan.sideThreads,
  };
}

/**
 * 1x: the measured shape. 3x: 3x the agents, sections, side threads and channels; the 10 heavy chats are
 * also 3x as long with 3x the diagrams, tables, code and images.
 */
export function dataPlan(scale: SeedScaleName): DataPlan {
  const factor = scale === "3x" ? 3 : 1;
  const full = [
    ...BASE_CHATS,
    ...SMALL_ROWS.map((rows) => ({
      rows,
      diagrams: 0,
      recentDiagrams: 0,
      tables: 2,
      codeBlocks: 1,
      images: 2,
      sideThreads: [],
    })),
  ];
  const chats =
    scale === "smoke"
      ? full.slice(0, 12).map((chat) => ({
          ...chat,
          rows: Math.ceil(chat.rows / 10),
          diagrams: Math.ceil(chat.diagrams / 3),
          recentDiagrams: Math.ceil(chat.recentDiagrams / 3),
          tables: Math.ceil(chat.tables / 10),
          codeBlocks: Math.ceil(chat.codeBlocks / 10),
          images: Math.ceil(chat.images / 20),
          sideThreads: chat.sideThreads.slice(0, 1).map((rows) => Math.ceil(rows / 10)),
        }))
      : full;
  const sections: string[] = [];
  for (let copy = 0; copy < factor; copy += 1) {
    for (const name of SECTION_NAMES) sections.push(copy === 0 ? name : `${name} ${copy + 1}`);
  }
  const agents: AgentPlan[] = [];
  for (let copy = 0; copy < factor; copy += 1) {
    chats.forEach((chat, index) => {
      const number = copy * chats.length + index + 1;
      const heavy = copy === 0 && index < HEAVY_CHATS;
      const base = AGENT_NAMES[index] ?? `Agent ${index + 1}`;
      agents.push({
        id: `perf-agent-${String(number).padStart(3, "0")}`,
        name: copy === 0 ? base : `${base} ${copy + 1}`,
        // 2 of every 29 agents stay outside a section, like the live sidebar.
        section: index >= chats.length - 2 ? null : copy * SECTION_NAMES.length + (index % SECTION_NAMES.length),
        chat: heavy ? scaled(chat, factor) : chat,
        heavy,
      });
    });
  }
  const heavyAgentIds = agents.filter((agent) => agent.heavy).map((agent) => agent.id);
  const first = heavyAgentIds[0];
  const stream = agents.find(
    (agent) => agent.heavy && agent.id !== first && agent.chat.recentDiagrams >= (scale === "smoke" ? 5 : 15),
  );
  if (!first || !stream) throw new Error("The data plan has no heavy chart chat.");
  return {
    scale,
    sections,
    agents,
    channels: 4 * factor,
    channelMessages: 100,
    heaviestChartAgentId: first,
    heavyAgentIds,
    streamAgentId: stream.id,
  };
}
