// Fork perf harness: synthetic chat content. Nothing here comes from a real chat; only the counts and
// sizes in data-shape.ts were measured (on a read-only copy of the live database, rows counted only).
import { deflateSync } from "node:zlib";
import { strToU8 } from "fflate";

export class Random {
  #state: number;
  constructor(seed: number) {
    this.#state = seed >>> 0 || 1;
  }
  next(): number {
    // Mulberry32: fast, deterministic, good enough for fixtures.
    this.#state = (this.#state + 0x6d2b79f5) >>> 0;
    let value = this.#state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.next() * items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  }
  chance(probability: number): boolean {
    return this.next() < probability;
  }
}

const EMOJI = [
  "🚀",
  "✅",
  "⚠️",
  "🧪",
  "📦",
  "🔁",
  "🛑",
  "🧠",
  "📊",
  "🔒",
  "🌐",
  "💾",
  "🧭",
  "🛠️",
  "📨",
  "⏱️",
  "🔥",
  "🎯",
  "🧩",
  "📝",
];
const NOUNS = [
  "build",
  "deploy",
  "review",
  "cache",
  "queue",
  "worker",
  "database",
  "index",
  "export",
  "import",
  "parser",
  "router",
  "session",
  "token",
  "upload",
  "renderer",
  "scheduler",
  "billing",
  "search",
  "sync",
  "backup",
  "report",
  "webhook",
  "gateway",
  "ledger",
  "invoice",
  "preview",
  "thumbnail",
  "migration",
  "release",
];
const VERBS = [
  "checks",
  "builds",
  "sends",
  "retries",
  "merges",
  "reads",
  "writes",
  "splits",
  "drafts",
  "signs",
  "ships",
  "tags",
];
const PHASES = ["Intake", "Plan", "Build", "Verify", "Ship", "Watch", "Recover", "Archive"];
const TOPICS = [
  "the release train",
  "the invoice export",
  "the onboarding flow",
  "the search index",
  "the nightly backup",
  "the pricing page",
  "the sync protocol",
  "the crash reports",
  "the partner API",
  "the image pipeline",
  "the support inbox",
  "the data warehouse",
  "the audit log",
  "the mobile build",
  "the analytics dashboard",
];

function label(random: Random): string {
  const words = [random.pick(NOUNS), random.pick(VERBS), random.pick(NOUNS)];
  if (random.chance(0.3)) words.push(`#${random.int(1, 999)}`);
  return `${random.pick(EMOJI)} ${words.join(" ")}`;
}

export type DiagramSize = "medium" | "big" | "huge";

/** A flowchart like the ones agents draw: subgraphs, emoji labels, edge labels, class styles. */
export function mermaidFlowchart(random: Random, size: DiagramSize): string {
  const groups = size === "medium" ? random.int(1, 2) : size === "big" ? random.int(3, 4) : random.int(5, 7);
  const perGroup = size === "medium" ? random.int(3, 4) : size === "big" ? random.int(4, 6) : random.int(5, 8);
  const lines = [`flowchart ${random.pick(["TD", "LR", "TB"])}`];
  const ids: string[][] = [];
  for (let group = 0; group < groups; group += 1) {
    const phase = PHASES[group % PHASES.length] ?? "Step";
    lines.push(`  subgraph G${group}["${random.pick(EMOJI)} ${phase} ${group + 1}"]`);
    if (random.chance(0.4)) lines.push(`    direction ${random.pick(["LR", "TB"])}`);
    const members: string[] = [];
    for (let node = 0; node < perGroup; node += 1) {
      const id = `N${group}_${node}`;
      members.push(id);
      const shape = random.int(0, 5);
      const text = label(random);
      if (shape === 0) lines.push(`    ${id}{"${text}?"}`);
      else if (shape === 1) lines.push(`    ${id}(["${text}"])`);
      else if (shape === 2) lines.push(`    ${id}[("${text}")]`);
      else lines.push(`    ${id}["${text}"]`);
    }
    for (let node = 1; node < members.length; node += 1) {
      const edge = random.chance(0.3)
        ? `-->|${random.pick(["yes", "no", "retry", "ok", "timeout", "done"])}|`
        : random.pick(["-->", "-.->", "==>"]);
      lines.push(`    ${members[node - 1]} ${edge} ${members[node]}`);
    }
    lines.push("  end");
    ids.push(members);
  }
  for (let group = 1; group < ids.length; group += 1) {
    const from = random.pick(ids[group - 1] ?? []);
    const to = random.pick(ids[group] ?? []);
    lines.push(`  ${from} -->|${random.pick(EMOJI)} ${random.pick(VERBS)}| ${to}`);
    if (random.chance(0.5) && group > 1)
      lines.push(`  ${random.pick(ids[group] ?? [])} -.-> ${random.pick(ids[0] ?? [])}`);
  }
  lines.push("  classDef hot fill:#4a1d1d,stroke:#f87171,color:#fff");
  lines.push("  classDef ok fill:#123524,stroke:#4ade80,color:#fff");
  lines.push(`  class ${ids.map((members) => members[0]).join(",")} hot`);
  lines.push(`  class ${ids.map((members) => members[members.length - 1]).join(",")} ok`);
  return lines.join("\n");
}

export function mermaidSequence(random: Random): string {
  const actors = ["User", "App", "API", "Worker", "DB"].slice(0, random.int(3, 5));
  const lines = ["sequenceDiagram", "  autonumber", ...actors.map((actor) => `  participant ${actor}`)];
  for (let step = 0; step < random.int(8, 16); step += 1) {
    const from = random.pick(actors);
    const to = random.pick(actors.filter((actor) => actor !== from));
    lines.push(`  ${from}${random.pick(["->>", "-->>", "-)"])}${to}: ${label(random)}`);
    if (random.chance(0.15)) lines.push(`  Note over ${from},${to}: ${random.pick(EMOJI)} ${random.pick(NOUNS)} ready`);
  }
  return lines.join("\n");
}

export function mermaidDiagram(random: Random, size: DiagramSize): string {
  return random.chance(0.12) ? mermaidSequence(random) : mermaidFlowchart(random, size);
}

export function markdownTable(random: Random): string {
  const columns = random.int(4, 7);
  const rows = random.int(5, 22);
  const header = ["Item", "Owner", "Status", "Before", "After", "Notes", "Link"].slice(0, columns);
  const lines = [
    `| ${header.join(" | ")} |`,
    `| ${header.map((_, index) => (index >= 3 && index <= 4 ? "---:" : "---")).join(" | ")} |`,
  ];
  for (let row = 0; row < rows; row += 1) {
    const cells = [
      `${random.pick(NOUNS)} ${row + 1}`,
      random.pick(["Atlas", "Nova", "Forge", "Scout", "Pulse", "Echo"]),
      random.pick(["✅ done", "⏳ running", "⚠️ blocked", "🛑 failed", "🆕 new"]),
      `${random.int(10, 900)} ms`,
      `${random.int(5, 400)} ms`,
      `${random.pick(VERBS)} the ${random.pick(NOUNS)} with \`${random.pick(NOUNS)}-${random.int(1, 99)}\``,
      `[PR #${random.int(100, 9999)}](https://example.com/pr/${random.int(100, 9999)})`,
    ].slice(0, columns);
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

const CODE_LANGUAGES = ["ts", "python", "sql", "bash", "rust", "json", "tsx", "go"] as const;

export function codeBlock(random: Random, minLines: number, maxLines: number): string {
  const language = random.pick(CODE_LANGUAGES);
  const count = random.int(minLines, maxLines);
  const lines: string[] = [];
  for (let line = 0; line < count; line += 1) {
    const noun = random.pick(NOUNS);
    const indent = "  ".repeat(line % 4);
    switch (language) {
      case "python":
        lines.push(
          `${indent}${line % 6 === 0 ? `def ${noun}_${line}(items):` : `result_${line} = [x * ${line} for x in items if x.${noun}]`}`,
        );
        break;
      case "sql":
        lines.push(
          line % 5 === 0
            ? `SELECT id, ${noun}, created_at FROM ${noun}s`
            : `  WHERE ${noun}_id = ${line} AND status <> 'archived'`,
        );
        break;
      case "bash":
        lines.push(
          `${line % 3 === 0 ? "#" : ""} bun run ${noun}:${random.pick(VERBS)} --step=${line} | tee /tmp/${noun}.log`,
        );
        break;
      case "json":
        lines.push(`${indent}"${noun}_${line}": { "count": ${random.int(0, 999)}, "ok": ${random.chance(0.5)} },`);
        break;
      default:
        lines.push(
          line % 7 === 0
            ? `export async function ${noun}${line}(input: readonly ${random.pick(["string", "number", "Item"])}[]) {`
            : `${indent}const ${noun}${line} = await ${random.pick(NOUNS)}.${random.pick(VERBS)}(input[${line % 9}], { retries: ${line % 4} });`,
        );
    }
  }
  return `\`\`\`${language}\n${lines.join("\n")}\n\`\`\``;
}

export function paragraph(random: Random, sentences: number): string {
  const parts: string[] = [];
  for (let index = 0; index < sentences; index += 1) {
    const topic = random.pick(TOPICS);
    parts.push(
      random.pick([
        `I checked ${topic} again and the ${random.pick(NOUNS)} step now ${random.pick(VERBS)} the ${random.pick(NOUNS)} before it returns.`,
        `The ${random.pick(NOUNS)} in ${topic} took ${random.int(20, 900)} ms, down from ${random.int(900, 4000)} ms last week.`,
        `**${random.pick(NOUNS)}** ${random.pick(VERBS)} \`${random.pick(NOUNS)}-${random.int(1, 99)}\` and then waits for ${topic}.`,
        `See [the note on ${random.pick(NOUNS)}](https://example.com/notes/${random.int(1, 999)}) for the full reasoning.`,
        `Next, I ${random.pick(["will", "can"])} move the ${random.pick(NOUNS)} into one place so ${topic} has one owner.`,
      ]),
    );
  }
  return parts.join(" ");
}

export function bulletList(random: Random): string {
  const lines: string[] = [];
  for (let index = 0; index < random.int(3, 7); index += 1) {
    lines.push(`- ${random.pick(EMOJI)} ${paragraph(random, 1)}`);
    if (random.chance(0.25)) lines.push(`  - ${paragraph(random, 1)}`);
  }
  return lines.join("\n");
}

export interface ReplyParts {
  diagrams: DiagramSize[];
  tables: number;
  codeBlocks: number;
  longCode: boolean;
}

/** A final answer. Length follows the measured p50 (~700 characters) unless it carries blocks. */
export function assistantReply(random: Random, parts: ReplyParts): string {
  const sections: string[] = [];
  if (random.chance(0.6)) sections.push(`## ${random.pick(EMOJI)} ${random.pick(TOPICS).replace(/^the /u, "")}`);
  sections.push(paragraph(random, random.int(2, 5)));
  if (random.chance(0.5)) sections.push(bulletList(random));
  for (const size of parts.diagrams) {
    sections.push(`### ${random.pick(PHASES)} flow`, `\`\`\`mermaid\n${mermaidDiagram(random, size)}\n\`\`\``);
    if (random.chance(0.5)) sections.push(paragraph(random, random.int(1, 3)));
  }
  for (let index = 0; index < parts.tables; index += 1) sections.push(markdownTable(random));
  for (let index = 0; index < parts.codeBlocks; index += 1) {
    sections.push(parts.longCode ? codeBlock(random, 60, 160) : codeBlock(random, 6, 30));
  }
  if (random.chance(0.7)) sections.push(paragraph(random, random.int(1, 4)));
  return sections.join("\n\n");
}

export function userRequest(random: Random): string {
  const short = [
    `Can you check ${random.pick(TOPICS)} again?`,
    `Draw the ${random.pick(NOUNS)} flow as a chart please`,
    `What changed in ${random.pick(TOPICS)} since yesterday?`,
    `ok go ahead`,
    `Compare the ${random.pick(NOUNS)} numbers before and after`,
    `Why is the ${random.pick(NOUNS)} slow?`,
  ];
  return random.chance(0.12) ? `${random.pick(short)} ${paragraph(random, random.int(2, 5))}` : random.pick(short);
}

export function commentary(random: Random): string {
  return random.chance(0.8)
    ? `${random.pick(["Checking", "Reading", "Comparing", "Running", "Opening"])} the ${random.pick(NOUNS)} ${random.pick(["log", "config", "tests", "diff", "report"])} for ${random.pick(TOPICS)}.`
    : paragraph(random, random.int(2, 6));
}

export function toolCommand(random: Random): string {
  return random.pick([
    `rg -n "${random.pick(NOUNS)}" src/${random.pick(NOUNS)} | head -40`,
    `bun test src/${random.pick(NOUNS)}/${random.pick(NOUNS)}.test.ts`,
    `git log --oneline -20 -- src/${random.pick(NOUNS)}`,
    `sed -n '${random.int(1, 400)},${random.int(401, 800)}p' src/${random.pick(NOUNS)}.ts`,
    `curl -s https://example.com/api/${random.pick(NOUNS)} | jq '.items | length'`,
  ]);
}

// ---------------------------------------------------------------------------------------------- PNG

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(strToU8(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** A screenshot-like PNG: panels, text-like stripes and some noise, so it decodes like a real one. */
export function screenshotPng(width: number, height: number, seed: number): Uint8Array {
  const random = new Random(seed);
  const stride = 1 + width * 3;
  const raw = new Uint8Array(height * stride);
  // Draw at a quarter of the size, then repeat each pixel 4x4: fast, and it still decodes at full size.
  const cell = 4;
  const small = { width: Math.ceil(width / cell), height: Math.ceil(height / cell) };
  const panels = Array.from({ length: 6 }, () => ({
    x: random.int(0, small.width - 1),
    y: random.int(0, small.height - 1),
    w: random.int(small.width / 8, small.width / 2),
    h: random.int(small.height / 8, small.height / 2),
    color: [random.int(20, 230), random.int(20, 230), random.int(20, 230)],
  }));
  const base = [random.int(10, 40), random.int(10, 40), random.int(20, 50)];
  const row = new Uint8Array(width * 3);
  let noise = seed;
  for (let sy = 0; sy < small.height; sy += 1) {
    for (let sx = 0; sx < small.width; sx += 1) {
      let color = base;
      let invert = false;
      for (const panel of panels) {
        if (sx >= panel.x && sx < panel.x + panel.w && sy >= panel.y && sy < panel.y + panel.h) {
          color = panel.color;
          const line = (sy - panel.y) % 5;
          invert = line > 1 && line < 3 && ((sx - panel.x) * 7 + sy) % 23 < 17;
        }
      }
      noise = (noise * 1_103_515_245 + 12_345) >>> 0;
      const jitter = (noise >>> 29) - 4;
      for (let dx = 0; dx < cell && sx * cell + dx < width; dx += 1) {
        const offset = (sx * cell + dx) * 3;
        for (let channel = 0; channel < 3; channel += 1) {
          const value = color[channel] ?? 0;
          row[offset + channel] = Math.max(0, Math.min(255, (invert ? 255 - value : value) + jitter));
        }
      }
    }
    // PNG filters: "Sub" for the first row of a cell (repeated pixels become zeros), "Up" (all zeros)
    // for the 3 copies below it. The file stays small and zlib stays fast.
    const first = sy * cell * stride;
    raw[first] = 1;
    for (let index = 0; index < row.length; index += 1) {
      raw[first + 1 + index] = (row[index] ?? 0) - (index >= 3 ? (row[index - 3] ?? 0) : 0);
    }
    for (let dy = 1; dy < cell && sy * cell + dy < height; dy += 1) raw[(sy * cell + dy) * stride] = 2;
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(raw, { level: 6 }))),
    chunk("IEND", new Uint8Array()),
  ];
  const png = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}

// ------------------------------------------------------------------------------------- live stream

/** The answer the fake provider streams in the live-stream scenario: charts, a table and code. */
export function liveStreamAnswer(): string {
  const random = new Random(424_242);
  return [
    "## 🚀 Release flow, step by step",
    paragraph(random, 4),
    `\`\`\`mermaid\n${mermaidFlowchart(random, "big")}\n\`\`\``,
    paragraph(random, 3),
    bulletList(random),
    `\`\`\`mermaid\n${mermaidFlowchart(random, "huge")}\n\`\`\``,
    markdownTable(random),
    paragraph(random, 3),
    `\`\`\`mermaid\n${mermaidSequence(random)}\n\`\`\``,
    codeBlock(random, 30, 40),
    `\`\`\`mermaid\n${mermaidFlowchart(random, "big")}\n\`\`\``,
    paragraph(random, 4),
    `\`\`\`mermaid\n${mermaidFlowchart(random, "medium")}\n\`\`\``,
    markdownTable(random),
    `\`\`\`mermaid\n${mermaidFlowchart(random, "huge")}\n\`\`\``,
    paragraph(random, 3),
  ].join("\n\n");
}
