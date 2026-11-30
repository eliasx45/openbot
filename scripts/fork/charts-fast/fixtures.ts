export class Random {
  #state: number;
  constructor(seed: number) {
    this.#state = seed >>> 0 || 1;
  }
  next(): number {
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

const EMOJI = ["🚀", "✅", "⚠️", "🧪", "📦", "🔁", "🛑", "🧠", "📊", "🔒", "🌐", "💾", "🧭", "🛠️", "📨", "⏱️", "🔥", "🎯"];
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
  "webhook",
  "gateway",
  "ledger",
  "invoice",
  "migration",
  "release",
];
const VERBS = ["checks", "builds", "sends", "retries", "merges", "reads", "writes", "splits", "signs", "ships"];
const PHASES = ["Intake", "Plan", "Build", "Verify", "Ship", "Watch", "Recover", "Archive"];

function label(random: Random): string {
  const words = [random.pick(NOUNS), random.pick(VERBS), random.pick(NOUNS)];
  if (random.chance(0.3)) words.push(`#${random.int(1, 999)}`);
  return `${random.pick(EMOJI)} ${words.join(" ")}`;
}

export type ChartKind = "flowchart" | "huge-flowchart" | "sequence" | "class" | "gantt" | "malformed";

function flowchart(random: Random, groups: number, perGroup: number): string {
  const lines = [`flowchart ${random.pick(["TD", "LR"])}`];
  const ids: string[][] = [];
  for (let group = 0; group < groups; group += 1) {
    lines.push(`  subgraph G${group}["${random.pick(EMOJI)} ${PHASES[group % PHASES.length]} ${group + 1}"]`);
    const members: string[] = [];
    for (let node = 0; node < perGroup; node += 1) {
      const id = `N${group}_${node}`;
      members.push(id);
      const shape = random.int(0, 4);
      const text = label(random);
      if (shape === 0) lines.push(`    ${id}{"${text}?"}`);
      else if (shape === 1) lines.push(`    ${id}(["${text}"])`);
      else if (shape === 2) lines.push(`    ${id}[("${text}")]`);
      else lines.push(`    ${id}["${text}"]`);
    }
    for (let node = 1; node < members.length; node += 1) {
      const edge = random.chance(0.3)
        ? `-->|${random.pick(["yes", "no", "retry", "ok", "timeout"])}|`
        : random.pick(["-->", "-.->", "==>"]);
      lines.push(`    ${members[node - 1]} ${edge} ${members[node]}`);
    }
    lines.push("  end");
    ids.push(members);
  }
  for (let group = 1; group < ids.length; group += 1) {
    lines.push(
      `  ${random.pick(ids[group - 1] ?? [])} -->|${random.pick(EMOJI)} ${random.pick(VERBS)}| ${random.pick(ids[group] ?? [])}`,
    );
  }
  lines.push("  classDef hot fill:#4a1d1d,stroke:#f87171,color:#fff");
  lines.push("  classDef ok fill:#123524,stroke:#4ade80,color:#fff");
  lines.push(`  class ${ids.map((members) => members[0]).join(",")} hot`);
  lines.push(`  class ${ids.map((members) => members[members.length - 1]).join(",")} ok`);
  return lines.join("\n");
}

function sequence(random: Random): string {
  const actors = ["User", "App", "API", "Worker", "Queue", "DB"];
  const lines = ["sequenceDiagram", "  autonumber", ...actors.map((actor) => `  participant ${actor}`)];
  for (let step = 0; step < random.int(22, 30); step += 1) {
    const from = random.pick(actors);
    const to = random.pick(actors.filter((actor) => actor !== from));
    lines.push(`  ${from}${random.pick(["->>", "-->>", "-)"])}${to}: ${label(random)}`);
    if (random.chance(0.15)) lines.push(`  Note over ${from},${to}: ${random.pick(EMOJI)} ${random.pick(NOUNS)} ready`);
    if (random.chance(0.08))
      lines.push(`  loop ${random.pick(EMOJI)} every ${random.int(1, 9)} s`, `    ${to}->>${from}: poll`, "  end");
  }
  return lines.join("\n");
}

function classDiagram(random: Random): string {
  const names = Array.from({ length: random.int(9, 13) }, (_, index) => `${random.pick(NOUNS)}${index}`).map(
    (name) => name[0]?.toUpperCase() + name.slice(1),
  );
  const lines = ["classDiagram"];
  for (const name of names) {
    lines.push(`  class ${name} {`);
    for (let field = 0; field < random.int(2, 5); field += 1) lines.push(`    +${random.pick(NOUNS)}${field} : string`);
    for (let method = 0; method < random.int(1, 4); method += 1)
      lines.push(`    +${random.pick(VERBS)}(${random.pick(NOUNS)}) bool`);
    lines.push("  }");
  }
  for (let index = 1; index < names.length; index += 1) {
    const relation = random.pick(["<|--", "*--", "o--", "-->", "..>", "..|>"]);
    lines.push(`  ${names[random.int(0, index - 1)]} ${relation} ${names[index]} : ${random.pick(VERBS)}`);
  }
  return lines.join("\n");
}

function gantt(random: Random): string {
  const lines = ["gantt", "  title 🚀 Release plan", "  dateFormat YYYY-MM-DD", "  axisFormat %d %b"];
  let day = 1;
  for (let section = 0; section < random.int(4, 6); section += 1) {
    lines.push(`  section ${random.pick(EMOJI)} ${PHASES[section % PHASES.length]}`);
    for (let task = 0; task < random.int(3, 6); task += 1) {
      const length = random.int(1, 6);
      const status = random.pick(["done, ", "active, ", "crit, ", ""]);
      lines.push(
        `    ${random.pick(NOUNS)} ${random.pick(VERBS)} :${status}t${section}_${task}, 2026-11-${String(day).padStart(2, "0")}, ${length}d`,
      );
      day = Math.min(day + random.int(0, 2), 27);
    }
  }
  return lines.join("\n");
}

export function chartSource(random: Random, kind: ChartKind): string {
  if (kind === "flowchart") return flowchart(random, random.int(3, 4), random.int(4, 6));
  if (kind === "huge-flowchart") return flowchart(random, random.int(6, 7), random.int(7, 9));
  if (kind === "sequence") return sequence(random);
  if (kind === "class") return classDiagram(random);
  if (kind === "gantt") return gantt(random);
  return [
    "flowchart TD",
    '  A["🚀 start"] --> B{{"unclosed',
    "  B -->|yes| C[(]",
    "  C --> --> D",
    "  subgraph X",
    "  D --> A",
  ].join("\n");
}

export const CHART_KINDS: readonly ChartKind[] = Array.from({ length: 50 }, (_, index): ChartKind => {
  if (index === 24) return "malformed";
  if (index % 12 === 5) return "huge-flowchart";
  return (["flowchart", "sequence", "class", "gantt", "flowchart"] as const)[index % 5] ?? "flowchart";
});

export function chartMessage(random: Random, kind: ChartKind, index: number): string {
  const title = {
    flowchart: "Flow",
    "huge-flowchart": "Full system flow",
    sequence: "Sequence",
    class: "Model",
    gantt: "Plan",
    malformed: "Draft",
  }[kind];
  return [
    `### ${index + 1}. ${title} for the ${random.pick(NOUNS)} ${random.pick(NOUNS)}`,
    "",
    `Here is the ${kind.replace("-", " ")} diagram. The ${random.pick(NOUNS)} ${random.pick(VERBS)} the ${random.pick(NOUNS)} first.`,
    "",
    "```mermaid",
    chartSource(random, kind),
    "```",
    "",
    `Next, I check the ${random.pick(NOUNS)} and tell you what changed.`,
  ].join("\n");
}

/** Fork #174 (mermaid-timeout): the small flowchart from a live chat that showed "takes too long to draw". */
export const CAMERA_DIAGRAM = [
  "flowchart LR",
  '  A["Raw 1080p REF vs Clone"] --> B["Bad Contact Sheet (v1)\\n• 6 rows stacked -> 3026px tall\\n• Model downscales -> 0.95x blur\\n• Dark bevel invisible at 1x\\n• Crop slices corner off"]',
  '  B --> C["Blind Flash Critic\\n4.0 / 7 (misses 2/3 bevels)"]',
  '  A --> D["Optical Sheet (v2)\\n• Separate <=1600px sheets (>=2x zoom)\\n• Full connected-shape padding\\n• Gamma-0.42 dark-surface lift\\n• Mask out swapped portrait zones"]',
  '  D --> E["Same Blind Flash Critic\\n6.0 / 7 (3/3 Bevel Alpha, 91.7% prec)"]',
  "",
].join("\n");
