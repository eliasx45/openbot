// Fork perf harness: reads a Chrome trace (and a main-process .cpuprofile) and returns the bottom-up
// view: self time per function, mapped to the source file through the perf build's source maps, plus
// the time the renderer's main thread spent in style, layout, paint, GC and image decoding.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { originalPositionFor, TraceMap } from "@jridgewell/trace-mapping";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import { PROJECT_ROOT } from "./paths";

export interface HotFunction {
  name: string;
  location: string;
  selfMs: number;
  /** The caller that spent most of this self time (useful for native functions such as rAF). */
  topCaller?: string;
}

export interface TraceSummary {
  rendererMainBusyMs: number;
  phases: Record<string, number>;
  functions: HotFunction[];
}

interface CallFrame {
  functionName: string;
  url: string;
  lineNumber: number;
  columnNumber: number;
}

interface ProfileNode {
  id: number;
  callFrame: CallFrame;
  parent?: number;
  children?: number[];
}

interface CpuProfile {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
}

const PHASES: Record<string, string> = {
  UpdateLayoutTree: "Recalculate style",
  RecalculateStyles: "Recalculate style",
  Layout: "Layout",
  PrePaint: "Paint (main thread)",
  Paint: "Paint (main thread)",
  Layerize: "Paint (main thread)",
  UpdateLayer: "Paint (main thread)",
  Commit: "Paint (main thread)",
  HitTest: "Hit test",
  MinorGC: "Garbage collection",
  MajorGC: "Garbage collection",
  "BlinkGC.AtomicPhase": "Garbage collection",
  "V8.GC_MC_BACKGROUND_EVACUATE_COPY": "Garbage collection",
  ParseHTML: "Parse HTML/CSS",
  ParseAuthorStyleSheet: "Parse HTML/CSS",
  "Decode Image": "Image decode",
  ImageDecodeTask: "Image decode",
  "v8.compile": "Compile JS",
  "V8.CompileCode": "Compile JS",
  "v8.parseOnBackground": "Compile JS",
};

// ------------------------------------------------------------------------------------- source maps

const maps = new Map<string, TraceMap | null>();

function mapFor(url: string): TraceMap | null {
  let file: string | null = null;
  if (url.startsWith("openbot-app://app/"))
    file = join(PROJECT_ROOT, "out", "renderer", url.slice("openbot-app://app/".length).split("?")[0] ?? "");
  else if (url.startsWith("file://")) file = fileURLToPath(url);
  else if (url.startsWith("/")) file = url;
  if (!file) return null;
  const mapPath = `${file}.map`;
  if (maps.has(mapPath)) return maps.get(mapPath) ?? null;
  let map: TraceMap | null = null;
  try {
    if (existsSync(mapPath)) map = new TraceMap(readFileSync(mapPath, "utf8"));
  } catch {
    map = null;
  }
  maps.set(mapPath, map);
  return map;
}

function cleanSource(source: string): string {
  const parts = source.replaceAll("\\", "/").split("/");
  const nodeModules = parts.lastIndexOf("node_modules");
  if (nodeModules >= 0) {
    const scoped = parts[nodeModules + 1]?.startsWith("@") ? 2 : 1;
    return `node_modules/${parts.slice(nodeModules + 1, nodeModules + 1 + scoped).join("/")}/…/${parts[parts.length - 1]}`;
  }
  for (const root of ["src", "packages", "apps"]) {
    const index = parts.indexOf(root);
    if (index >= 0) return parts.slice(index).join("/");
  }
  return parts.filter((part) => part !== ".." && part !== ".").join("/");
}

function describe(frame: CallFrame): { name: string; location: string } {
  const shortUrl = frame.url ? (frame.url.split("/").pop() ?? frame.url) : "";
  const generated = {
    name: frame.functionName || "(anonymous)",
    location: shortUrl ? `${shortUrl}:${frame.lineNumber + 1}` : "(native)",
  };
  if (!frame.url || frame.lineNumber < 0) return generated;
  const map = mapFor(frame.url);
  if (!map) return generated;
  const original = originalPositionFor(map, { line: frame.lineNumber + 1, column: Math.max(0, frame.columnNumber) });
  if (!original.source) return generated;
  const minified = frame.functionName.length <= 2;
  const name = !minified ? frame.functionName : (original.name ?? (frame.functionName || "(anonymous)"));
  // A package with its own source map (main process: node_modules/effect/dist/…): keep the package name.
  const packageMatch = /node_modules\/((?:@[^/]+\/)?[^/]+)\//u.exec(frame.url);
  const source =
    packageMatch && !original.source.includes("node_modules")
      ? `node_modules/${packageMatch[1]}/…/${original.source.split("/").pop()}`
      : cleanSource(original.source);
  return { name, location: `${source}:${original.line ?? 0}` };
}

// ------------------------------------------------------------------------------------ bottom-up

export function bottomUp(profile: CpuProfile, limit = 40): HotFunction[] {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  // .cpuprofile files give children, trace chunks give parents: index both ways.
  const parentOf = new Map<number, ProfileNode>();
  for (const node of profile.nodes) for (const child of node.children ?? []) parentOf.set(child, node);
  const self = new Map<number, number>();
  for (let index = 0; index < profile.samples.length; index += 1) {
    const id = profile.samples[index];
    const delta = profile.timeDeltas[index + 1] ?? 0;
    if (id === undefined || delta <= 0) continue;
    self.set(id, (self.get(id) ?? 0) + delta);
  }
  const totals = new Map<string, HotFunction>();
  const callers = new Map<string, Map<string, number>>();
  for (const [id, micros] of self) {
    const node = byId.get(id);
    if (!node) continue;
    const frame = node.callFrame;
    if (frame.functionName === "(idle)" || frame.functionName === "(root)") continue;
    const { name, location } = describe(frame);
    const key = `${name}\u0000${location}`;
    const entry = totals.get(key) ?? { name, location, selfMs: 0 };
    entry.selfMs += micros / 1000;
    totals.set(key, entry);
    const parent = node.parent !== undefined ? byId.get(node.parent) : parentOf.get(id);
    if (parent && parent.callFrame.functionName !== "(root)") {
      const caller = describe(parent.callFrame);
      const byCaller = callers.get(key) ?? new Map<string, number>();
      const callerKey = `${caller.name} (${caller.location})`;
      byCaller.set(callerKey, (byCaller.get(callerKey) ?? 0) + micros / 1000);
      callers.set(key, byCaller);
    }
  }
  return [...totals.entries()]
    .map(([key, entry]) => {
      const top = [...(callers.get(key) ?? new Map<string, number>())].sort((left, right) => right[1] - left[1])[0];
      return {
        ...entry,
        selfMs: Math.round(entry.selfMs * 10) / 10,
        ...(top ? { topCaller: `${top[0]} ${Math.round(top[1])} ms` } : {}),
      };
    })
    .sort((left, right) => right.selfMs - left.selfMs)
    .slice(0, limit);
}

export function summarizeCpuProfile(path: string): HotFunction[] {
  return bottomUp(CpuProfileFile.parse(JSON.parse(readFileSync(path, "utf8"))));
}

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  id?: string;
  args?: {
    name?: string;
    data?: { cpuProfile?: { nodes?: ProfileNode[]; samples?: number[] }; timeDeltas?: number[] };
  };
}

// Trace events are trusted (the harness's own trace); only the outer shape is checked.
const TraceEvents = z.custom<TraceEvent[]>((value) => Array.isArray(value));
const TraceFile = z.union([TraceEvents, z.object({ traceEvents: TraceEvents })]);
const CpuProfileFile = z.custom<CpuProfile>(
  (value) => isDynamicRecord(value) && Array.isArray(value.nodes) && Array.isArray(value.samples),
);

export function summarizeTrace(path: string): TraceSummary {
  const parsed = TraceFile.parse(JSON.parse(readFileSync(path, "utf8")));
  const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
  const mainThreads = new Set<string>();
  for (const event of events) {
    if (event.ph === "M" && event.name === "thread_name" && event.args?.name === "CrRendererMain")
      mainThreads.add(`${event.pid}:${event.tid}`);
  }
  // The app window's renderer is the main thread with the most work.
  const busy = new Map<string, number>();
  for (const event of events) {
    const key = `${event.pid}:${event.tid}`;
    if (event.ph === "X" && event.name === "RunTask" && mainThreads.has(key))
      busy.set(key, (busy.get(key) ?? 0) + (event.dur ?? 0));
  }
  const main = [...busy].sort((left, right) => right[1] - left[1])[0]?.[0] ?? "";
  const [mainPid] = main.split(":").map(Number);
  const phases: Record<string, number> = {};
  const open = new Map<string, number[]>();
  for (const event of events) {
    const label = PHASES[event.name];
    if (!label || event.pid !== mainPid) continue;
    const onMain = `${event.pid}:${event.tid}` === main;
    // Image decode and compile also run on worker threads of the same renderer; count them all.
    if (!onMain && label !== "Image decode" && label !== "Compile JS") continue;
    if (event.ph === "X") phases[label] = (phases[label] ?? 0) + (event.dur ?? 0) / 1000;
    else if (event.ph === "B")
      open.set(`${event.tid}:${event.name}`, [...(open.get(`${event.tid}:${event.name}`) ?? []), event.ts]);
    else if (event.ph === "E") {
      const stack = open.get(`${event.tid}:${event.name}`);
      const began = stack?.pop();
      if (began !== undefined) phases[label] = (phases[label] ?? 0) + (event.ts - began) / 1000;
    }
  }
  for (const key of Object.keys(phases)) phases[key] = Math.round(phases[key] ?? 0);
  // CPU profile chunks of the main thread: merge nodes and samples across chunks.
  const nodes = new Map<number, ProfileNode>();
  const samples: number[] = [];
  const deltas: number[] = [];
  let profileId: string | undefined;
  for (const event of events) {
    if (event.name === "Profile" && `${event.pid}:${event.tid}` === main) profileId ??= event.id;
  }
  for (const event of events) {
    if (event.name !== "ProfileChunk" || event.pid !== mainPid || (profileId !== undefined && event.id !== profileId))
      continue;
    const data = event.args?.data;
    for (const node of data?.cpuProfile?.nodes ?? []) nodes.set(node.id, node);
    samples.push(...(data?.cpuProfile?.samples ?? []));
    deltas.push(...(data?.timeDeltas ?? []));
  }
  const functions = samples.length > 0 ? bottomUp({ nodes: [...nodes.values()], samples, timeDeltas: deltas }) : [];
  return { rendererMainBusyMs: Math.round((busy.get(main) ?? 0) / 1000), phases, functions };
}
