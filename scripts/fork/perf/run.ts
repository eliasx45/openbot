// Fork perf harness: one command for a full before/after run.
//
//   bun scripts/fork/perf/run.ts --label before
//   bun scripts/fork/perf/run.ts --label after --compare before
//
// Options: --scale 1x|3x|smoke (default 1x), --scenarios a,b (ids or prefixes), --runs N (default 1),
// --no-record (skip the mp4 pass), --no-build (use out/ as it is), --out <dir> (default
// ~/OpenBot/Shared/gotham/perf/<label> for 1x, <label>/<scale> otherwise).
//
// Per scenario: a measured pass (Chrome trace with the V8 sampler, main-process CPU profile, page
// metrics) and a separate recording pass (CDP screencast to mp4), so the video costs nothing in the
// numbers. Each pass restores the seed and starts the app again.
import { execFileSync, execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, totalmem } from "node:os";
import { basename, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { z } from "zod";
import type { InspectorClient } from "../../dev-automation/inspector-client";
import { dataPlan } from "./data-shape";
import { writePerfFakeCodex } from "./fake-codex";
import { launchPerfApp, type PerfApp } from "./launch";
import { type PageMetrics, startPageMetrics, stopPageMetrics } from "./page-metrics";
import {
  acquireHarnessLock,
  DEFAULT_RESULTS_ROOT,
  PERF_ROOT,
  PROJECT_ROOT,
  type SeedScaleName,
  templateRoot,
} from "./paths";
import { type Recording, startRecording } from "./recording";
import { SCENARIOS, type Scenario, type ScenarioContext, type Values } from "./scenarios";
import { MANIFEST_FILE, parseScale, restoreTemplate, type SeedManifest, seed } from "./seed";
import { type HotFunction, summarizeCpuProfile, summarizeTrace, type TraceSummary } from "./trace-analysis";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "./warmup";

const logger = createOpenBotLogger("perf-run", (line) => process.stderr.write(`${line}\n`), "info");
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const TRACE_CATEGORIES = [
  "-*",
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "disabled-by-default-devtools.timeline.frame",
  "v8.execute",
  "blink.user_timing",
  "toplevel",
  "disabled-by-default-v8.cpu_profiler",
];
/**
 * Runs need no Auth API: the seed holds a signed-in session of the local fake account, and the app keeps it
 * when the account server cannot be reached. This address refuses connections at once.
 */
const NO_AUTH_API = "http://127.0.0.1:9";

/** Quiet time after start-up before a warm scenario prepares, so provider checks and indexing end. */
const STARTUP_QUIET_MS = 8_000;

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1]?.startsWith("--"))
    return process.argv[index + 1];
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}
const flag = (name: string) => process.argv.includes(`--${name}`);

interface PhaseResult {
  name: string;
  metrics: PageMetrics;
}

export interface ScenarioResult {
  id: string;
  title: string;
  error: string | null;
  values: Values;
  phases: PhaseResult[];
  trace: string | null;
  mainProfile: string | null;
  video: string | null;
  traceSummary: TraceSummary | null;
  mainFunctions: HotFunction[];
  log: string[];
}

export interface RunResults {
  label: string;
  scale: SeedScaleName;
  startedAt: string;
  finishedAt: string;
  commit: string;
  dirty: boolean;
  machine: {
    cpus: number;
    memoryGb: number;
    loadAverageStart: number[];
    loadAverageEnd: number[];
    viewport: string | null;
  };
  seed: SeedManifest["counts"];
  scenarios: ScenarioResult[];
}

const BuildMarker = z.object({ commit: z.string(), dirty: z.boolean() });
const ResultsFile = z.custom<RunResults>(
  (value) => isDynamicRecord(value) && Array.isArray(value.scenarios) && typeof value.label === "string",
);
const ManifestFile = z.custom<SeedManifest>((value) => isDynamicRecord(value) && isDynamicRecord(value.counts));

function readResults(path: string): RunResults {
  return ResultsFile.parse(JSON.parse(readFileSync(path, "utf8")));
}

function readManifest(path: string): SeedManifest {
  return ManifestFile.parse(JSON.parse(readFileSync(path, "utf8")));
}

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: PROJECT_ROOT, encoding: "utf8" }).trim();
}

function build(): void {
  const commit = git(["rev-parse", "HEAD"]);
  const dirty = git(["status", "--porcelain", "--", "src", "packages", "electron.vite.config.ts"]) !== "";
  const marker = join(PROJECT_ROOT, "out", "perf-build.json");
  logger.info(
    `building the app (perf build: production + source maps) at ${commit.slice(0, 9)}${dirty ? " + changes" : ""}`,
  );
  execSync("bun run build", {
    cwd: PROJECT_ROOT,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, OPENBOT_PERF_BUILD: "1", OPENBOT_BENCH_BUILD: "" },
  });
  writeFileSync(marker, `${JSON.stringify({ commit, dirty, builtAt: new Date().toISOString() })}\n`);
}

async function startMainProfile(inspector: InspectorClient | null): Promise<(() => Promise<unknown>) | null> {
  if (!inspector) return null;
  await inspector.send("Profiler.enable");
  await inspector.send("Profiler.setSamplingInterval", { interval: 500 }).catch(() => undefined);
  await inspector.send("Profiler.start");
  return async () => {
    const result = await inspector.send("Profiler.stop");
    await inspector.send("Profiler.disable").catch(() => undefined);
    return isDynamicRecord(result) ? (result.profile ?? null) : null;
  };
}

async function runScenario(
  scenario: Scenario,
  pass: "measure" | "record",
  scale: SeedScaleName,
  out: string,
  authUrl: string,
  attempt: number,
): Promise<ScenarioResult> {
  const plan = dataPlan(scale);
  restoreTemplate(scale);
  const work = join(PERF_ROOT, "work", scenario.id);
  const codex = await writePerfFakeCodex(join(work, "fake-codex"));
  const suffix = attempt > 0 ? `-run${attempt + 1}` : "";
  const result: ScenarioResult = {
    id: scenario.id,
    title: scenario.title,
    error: null,
    values: {},
    phases: [],
    trace: null,
    mainProfile: null,
    video: null,
    traceSummary: null,
    mainFunctions: [],
    log: [],
  };
  const tracePath = join(out, "traces", `${scenario.id}${suffix}.trace.json`);
  let tracing = false;
  const startTrace = async (browser: PerfApp["browser"]) => {
    mkdirSync(join(out, "traces"), { recursive: true });
    await browser.startTracing(undefined, { path: tracePath, categories: TRACE_CATEGORIES });
    tracing = true;
  };
  const app = await launchPerfApp({
    authApiUrl: authUrl,
    environment: codex.environment,
    logPath: join(out, "logs", `${scenario.id}-${pass}${suffix}.log`),
    // A cold start is traced from before the window opens.
    ...(scenario.cold && pass === "measure" ? { beforeWindow: startTrace } : {}),
  });
  const { page } = app;
  const inspector = app.inspector;
  const measuring: { stopMain: (() => Promise<unknown>) | null; recording: Recording | null } = {
    stopMain: null,
    recording: null,
  };
  let phaseName = "main";
  const context: ScenarioContext = {
    app,
    page,
    inspector,
    plan,
    codex,
    record: (values) => Object.assign(result.values, values),
    phase: async (name) => {
      if (pass === "measure") {
        result.phases.push({ name: phaseName, metrics: await stopPageMetrics(page) });
        await startPageMetrics(page);
      }
      phaseName = name;
    },
    log: (line) => {
      result.log.push(line);
      logger.warn(`${scenario.id}: ${line}`);
    },
  };
  const mainPath = join(out, "traces", `${scenario.id}${suffix}-main.cpuprofile`);
  const startMeasuring = async () => {
    if (pass === "measure") {
      if (!tracing) await startTrace(app.traceBrowser);
      measuring.stopMain = await startMainProfile(inspector);
      await startPageMetrics(page);
    } else {
      mkdirSync(join(out, "videos"), { recursive: true });
      measuring.recording = await startRecording(page, join(out, "videos", `${scenario.id}.mp4`), join(work, "frames"));
    }
  };
  try {
    if (scenario.cold) {
      await startMeasuring();
      await waitForWorkspace(page);
    } else {
      await waitForWorkspace(page);
      await dismissWhatsNew(page);
      await dismissPromotions(page);
      await wait(STARTUP_QUIET_MS);
      await scenario.prepare?.(context);
      await wait(1_000);
      await startMeasuring();
    }
    await scenario.act(context);
  } catch (error) {
    result.error = error instanceof Error ? error.message.split("\n").slice(0, 3).join(" ") : String(error);
    logger.error(`${scenario.id} (${pass}) failed: ${result.error}`);
    await page
      .screenshot({ path: join(out, "logs", `${scenario.id}-${pass}${suffix}-failed.png`) })
      .catch(() => undefined);
  } finally {
    try {
      if (pass === "measure") {
        const metrics = await stopPageMetrics(page).catch(() => null);
        if (metrics) result.phases.push({ name: phaseName, metrics });
        const viewport = await page
          .evaluate(() => `${innerWidth}x${innerHeight}@${devicePixelRatio}x`)
          .catch(() => null);
        if (viewport) result.values.viewport = viewport;
        const mainProfile = measuring.stopMain ? await measuring.stopMain().catch(() => null) : null;
        if (mainProfile) {
          writeFileSync(mainPath, JSON.stringify(mainProfile));
          result.mainProfile = mainPath;
        }
        if (tracing) {
          await app.traceBrowser.stopTracing();
          result.trace = tracePath;
        }
      } else if (measuring.recording) {
        const video = await measuring.recording.stop();
        result.video = join(out, "videos", `${scenario.id}.mp4`);
        result.values["video.frames"] = video.frames;
        result.values["video.seconds"] = video.seconds;
      }
    } finally {
      await app.stop();
    }
  }
  if (result.trace) {
    try {
      result.traceSummary = summarizeTrace(result.trace);
    } catch (error) {
      result.log.push(`trace analysis failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    // DevTools opens .json.gz traces directly.
    writeFileSync(`${result.trace}.gz`, gzipSync(readFileSync(result.trace)));
    rmSync(result.trace);
    result.trace = `${result.trace}.gz`;
  }
  if (result.mainProfile) {
    try {
      result.mainFunctions = summarizeCpuProfile(result.mainProfile).slice(0, 25);
    } catch {}
  }
  return result;
}

/** A start that fails (the app or CDP too slow on a busy machine) is tried once more, then recorded. */
async function runScenarioSafely(
  scenario: Scenario,
  pass: "measure" | "record",
  scale: SeedScaleName,
  out: string,
  authUrl: string,
  attempt: number,
): Promise<ScenarioResult> {
  let failure = "";
  for (let start = 0; start < 2; start += 1) {
    try {
      return await runScenario(scenario, pass, scale, out, authUrl, attempt);
    } catch (error) {
      failure = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
      logger.warn(`${scenario.id} (${pass}): the app did not start (${failure})`);
    }
  }
  return {
    id: scenario.id,
    title: scenario.title,
    error: `the app did not start twice: ${failure}`,
    values: {},
    phases: [],
    trace: null,
    mainProfile: null,
    video: null,
    traceSummary: null,
    mainFunctions: [],
    log: [],
  };
}

// ---------------------------------------------------------------------------------------- summary

function sumPhases(
  result: ScenarioResult,
  pick: (metrics: PageMetrics) => number,
  mode: "sum" | "max" | "first" = "sum",
): number | null {
  const values = result.phases.map((phase) => pick(phase.metrics));
  if (values.length === 0) return null;
  if (mode === "max") return Math.max(...values);
  if (mode === "first") return values[0] ?? null;
  return values.reduce((sum, value) => sum + value, 0);
}

export function headline(result: ScenarioResult): Record<string, number | string | null> {
  const frames = result.phases.reduce((sum, phase) => sum + phase.metrics.frames, 0);
  const duration = result.phases.reduce((sum, phase) => sum + phase.metrics.durationMs, 0);
  const dropped = sumPhases(result, (metrics) => metrics.droppedFrames);
  const expected = result.phases.reduce(
    (sum, phase) => sum + phase.metrics.durationMs / phase.metrics.frameIntervalMs,
    0,
  );
  const chatPaint =
    result.values["start.firstChatShownMs"] ??
    result.values["open.shownMs"] ??
    result.values["rapid.shownP50Ms"] ??
    null;
  const settled =
    result.values["start.firstChatSettledMs"] ??
    result.values["open.settledMs"] ??
    result.values["settled.settledP50Ms"] ??
    null;
  const withInteractions = result.phases.filter((phase) => phase.metrics.interactions > 0);
  const withInputs = result.phases.filter((phase) => phase.metrics.inputs > 0);
  // Event Timing reports only interactions over 16 ms: inputs without entries were all fast (0).
  const interactionP95 = withInteractions.length
    ? Math.max(...withInteractions.map((phase) => phase.metrics.interactionP95Ms))
    : withInputs.length
      ? 0
      : null;
  const inputP95 =
    result.values["ui.inputToFrameP95Ms"] ??
    result.values["mermaid.inputToFrameP95Ms"] ??
    (withInputs.length ? Math.max(...withInputs.map((phase) => phase.metrics.inputToFrameP95Ms)) : null);
  return {
    fps: duration > 0 ? Math.round((frames / duration) * 10_000) / 10 : null,
    droppedPct: expected > 0 && dropped !== null ? Math.round((dropped / expected) * 1000) / 10 : null,
    longTasks: sumPhases(result, (metrics) => metrics.longTasks),
    longTaskTotalMs: sumPhases(result, (metrics) => metrics.longTaskTotalMs),
    longTaskMaxMs: sumPhases(result, (metrics) => metrics.longTaskMaxMs, "max"),
    interactionP95Ms: interactionP95,
    inputToFrameP95Ms: typeof inputP95 === "number" ? inputP95 : null,
    chatFirstPaintMs: typeof chatPaint === "number" ? chatPaint : null,
    chatSettledMs: typeof settled === "number" ? settled : null,
    heapPeakMb: sumPhases(result, (metrics) => metrics.heapPeakMb, "max"),
    rendererBusyMs: result.traceSummary?.rendererMainBusyMs ?? null,
    durationS: Math.round(duration / 100) / 10,
  };
}

const HEADLINE_LABELS: [string, string][] = [
  ["fps", "FPS"],
  ["droppedPct", "Dropped frames %"],
  ["longTasks", "Long tasks"],
  ["longTaskTotalMs", "Long task total ms"],
  ["longTaskMaxMs", "Long task max ms"],
  ["interactionP95Ms", "Interaction p95 ms (Event Timing)"],
  ["inputToFrameP95Ms", "Input → next frame p95 ms"],
  ["chatFirstPaintMs", "Chat first paint ms"],
  ["chatSettledMs", "Chat settled ms"],
  ["heapPeakMb", "JS heap peak MB"],
  ["rendererBusyMs", "Renderer main thread busy ms"],
  ["durationS", "Measured s"],
];

function cell(value: number | string | null | undefined): string {
  return value === null || value === undefined ? "–" : String(value);
}

interface Offender {
  name: string;
  location: string;
  ms: number;
  scenario: string;
  file: string;
  kind: string;
  caller: string;
}

export function offenders(results: RunResults, out: string, limit = 10): Offender[] {
  const best = new Map<string, Offender>();
  const consider = (entry: Offender) => {
    const key = `${entry.kind}|${entry.name}|${entry.location}`;
    const current = best.get(key);
    if (!current || current.ms < entry.ms) best.set(key, entry);
  };
  for (const scenario of results.scenarios) {
    const trace = scenario.trace ? basename(scenario.trace) : "";
    for (const fn of scenario.traceSummary?.functions ?? []) {
      if (fn.name === "(idle)" || fn.name === "(root)") continue;
      consider({
        kind: "renderer JS",
        name: fn.name,
        location: fn.location,
        ms: fn.selfMs,
        scenario: scenario.id,
        file: `traces/${trace}`,
        caller: fn.topCaller ?? "",
      });
    }
    for (const [phase, ms] of Object.entries(scenario.traceSummary?.phases ?? {})) {
      consider({
        kind: "renderer phase",
        name: phase,
        location: "(Blink/V8)",
        ms,
        scenario: scenario.id,
        file: `traces/${trace}`,
        caller: "",
      });
    }
    for (const fn of scenario.mainFunctions) {
      if (fn.name === "(idle)" || fn.name === "(program)" || fn.name === "(root)") continue;
      consider({
        kind: "main process JS",
        name: fn.name,
        location: fn.location,
        ms: fn.selfMs,
        scenario: scenario.id,
        file: scenario.mainProfile ? `traces/${basename(scenario.mainProfile)}` : "",
        caller: fn.topCaller ?? "",
      });
    }
  }
  void out;
  return [...best.values()]
    .filter((entry) => entry.name !== "(program)")
    .sort((left, right) => right.ms - left.ms)
    .slice(0, limit);
}

export function renderSummary(results: RunResults, out: string, compare: RunResults | null): string {
  const lines: string[] = [];
  lines.push(`# OpenBot UI perf: ${results.label}`, "");
  lines.push(
    `Commit \`${results.commit.slice(0, 9)}\`${results.dirty ? " (with uncommitted changes)" : ""}, seed ${results.scale} (${Object.entries(
      results.seed,
    )
      .map(([key, value]) => `${value} ${key}`)
      .join(", ")}).`,
  );
  lines.push(
    `Machine: ${results.machine.cpus} cores, ${results.machine.memoryGb} GB; load average ${results.machine.loadAverageStart.map((value) => value.toFixed(0)).join("/")} at start, ${results.machine.loadAverageEnd.map((value) => value.toFixed(0)).join("/")} at end; window ${results.machine.viewport ?? "?"}.`,
    `Run: ${results.startedAt} to ${results.finishedAt}. Command: \`bun scripts/fork/perf/run.ts --label ${results.label} --scale ${results.scale}\`.`,
    "",
  );
  lines.push("## Scenario × metric", "");
  const scenarios = results.scenarios;
  lines.push(`| Metric | ${scenarios.map((scenario) => scenario.id).join(" | ")} |`);
  lines.push(`| --- | ${scenarios.map(() => "---:").join(" | ")} |`);
  const heads = scenarios.map(headline);
  const before = compare ? new Map(compare.scenarios.map((scenario) => [scenario.id, headline(scenario)])) : null;
  for (const [key, label] of HEADLINE_LABELS) {
    const row = heads.map((head, index) => {
      const value = head[key];
      const old = before?.get(scenarios[index]?.id ?? "")?.[key];
      return old !== undefined && old !== null && value !== null ? `${cell(old)} → ${cell(value)}` : cell(value);
    });
    lines.push(`| ${label} | ${row.join(" | ")} |`);
  }
  lines.push(
    "",
    "Errors: " +
      (scenarios
        .filter((scenario) => scenario.error)
        .map((scenario) => `${scenario.id}: ${scenario.error}`)
        .join("; ") || "none") +
      ".",
    "",
  );
  lines.push("## Scenario details", "");
  for (const scenario of scenarios) {
    lines.push(`### ${scenario.id}: ${scenario.title}`, "");
    const values = Object.entries(scenario.values).filter(([key]) => key !== "viewport");
    if (values.length > 0) lines.push(values.map(([key, value]) => `\`${key}\` ${cell(value)}`).join(" · "), "");
    for (const phase of scenario.phases) {
      const metrics = phase.metrics;
      lines.push(
        `- phase \`${phase.name}\` (${(metrics.durationMs / 1000).toFixed(1)} s): ${metrics.fps} FPS (${metrics.frameIntervalMs} ms frames), ${metrics.droppedFrames} dropped (${metrics.droppedPct}%), worst frame ${metrics.worstFrameMs} ms, ${metrics.longTasks} long tasks (${metrics.longTaskTotalMs} ms, max ${metrics.longTaskMaxMs} ms), interactions p95 ${metrics.interactionP95Ms} ms, input→frame p95 ${metrics.inputToFrameP95Ms} ms, heap ${metrics.heapStartMb}→${metrics.heapEndMb} MB (peak ${metrics.heapPeakMb}).`,
      );
    }
    const phases = Object.entries(scenario.traceSummary?.phases ?? {}).sort((left, right) => right[1] - left[1]);
    if (phases.length > 0) lines.push(`- rendering: ${phases.map(([name, ms]) => `${name} ${ms} ms`).join(", ")}.`);
    const top = (scenario.traceSummary?.functions ?? []).filter((fn) => fn.name !== "(idle)").slice(0, 5);
    if (top.length > 0)
      lines.push(
        `- top renderer self time: ${top.map((fn) => `\`${fn.name}\` (${fn.location}) ${fn.selfMs} ms${fn.topCaller ? ` [from ${fn.topCaller}]` : ""}`).join("; ")}.`,
      );
    const main = scenario.mainFunctions.filter((fn) => fn.name !== "(idle)" && fn.name !== "(program)").slice(0, 3);
    if (main.length > 0)
      lines.push(
        `- top main-process self time: ${main.map((fn) => `\`${fn.name}\` (${fn.location}) ${fn.selfMs} ms`).join("; ")}.`,
      );
    const files = [
      scenario.trace && `traces/${basename(scenario.trace)}`,
      scenario.mainProfile && `traces/${basename(scenario.mainProfile)}`,
      scenario.video && `videos/${basename(scenario.video)}`,
    ].filter(Boolean);
    lines.push(`- files: ${files.map((file) => `\`${file}\``).join(", ") || "none"}.`);
    for (const line of scenario.log) lines.push(`- note: ${line}`);
    lines.push("");
  }
  lines.push("## Top 10 worst offenders (bottom-up self time, the scenario where each was worst)", "");
  lines.push(
    "| # | Kind | Function / phase | Source | ms | Scenario | Mostly called from | Evidence |",
    "| ---: | --- | --- | --- | ---: | --- | --- | --- |",
  );
  for (const [index, entry] of offenders(results, out).entries()) {
    lines.push(
      `| ${index + 1} | ${entry.kind} | \`${entry.name}\` | ${entry.location} | ${Math.round(entry.ms)} | ${entry.scenario} | ${entry.caller || "–"} | \`${entry.file}\` |`,
    );
  }
  lines.push(
    "",
    "## How to read",
    "",
    "- FPS and dropped frames come from a requestAnimationFrame loop in the app window; a 120 Hz display gives 8.3 ms frames. Idle parts of a scenario count as smooth frames.",
    "- Long tasks: main-thread tasks over 50 ms (PerformanceObserver). Interaction p95: Event Timing (input to next paint, 16 ms floor). Input → next frame: the harness's own time from each click or key to the first frame after it.",
    "- Chat first paint: from the click (or app spawn for cold-start) to the first frame that shows a message row of that chat; settled: its diagrams in view are drawn and nothing changes for 400 ms.",
    "- Offenders: self time from the V8 sampler in the trace (renderer) and in the main-process CPU profile, mapped to source files through the perf build's source maps. `(garbage collector)` and `(program)` are V8/Blink time outside JS. Open a `.trace.json.gz` in Chrome DevTools > Performance > Load profile; open a `.cpuprofile` the same way.",
    "- Videos come from a second pass of each scenario (CDP screencast), so they did not slow the measured pass.",
  );
  return `${lines.join("\n")}\n`;
}

// ------------------------------------------------------------------------------------------- main

async function main(): Promise<void> {
  useIsolatedRegistry();
  const label = option("label");
  if (!label || !/^[\w.-]+$/u.test(label)) throw new Error("Pass --label <name>, such as --label before.");
  const scale = parseScale(option("scale"));
  const runs = Math.max(1, Number(option("runs") ?? "1"));
  // 1x results go to <label>/, other scales to <label>/<scale>/.
  const out = resolve(
    option("out") ?? (scale === "1x" ? join(DEFAULT_RESULTS_ROOT, label) : join(DEFAULT_RESULTS_ROOT, label, scale)),
  );
  const selector = option("scenarios");
  const scenarios = selector
    ? SCENARIOS.filter((scenario) =>
        selector.split(",").some((part) => scenario.id === part.trim() || scenario.id.startsWith(part.trim())),
      )
    : SCENARIOS;
  if (scenarios.length === 0)
    throw new Error(`No scenario matches ${selector}. Known: ${SCENARIOS.map((scenario) => scenario.id).join(", ")}`);
  const compareOption = option("compare");
  const compareFile = compareOption
    ? existsSync(join(compareOption, "results.json"))
      ? join(compareOption, "results.json")
      : join(DEFAULT_RESULTS_ROOT, compareOption, ...(scale === "1x" ? [] : [scale]), "results.json")
    : null;
  const compare = compareFile && existsSync(compareFile) ? readResults(compareFile) : null;
  if (compareOption && !compare) throw new Error(`No results.json for --compare ${compareOption}.`);

  if (!flag("no-build")) build();
  if (!existsSync(join(PROJECT_ROOT, "out", "perf-build.json")))
    logger.warn("out/ is not a perf build: offenders will have no source names");
  await seed(scale, false);
  // Replace only what a run writes (a 1x run keeps <label>/3x/).
  for (const entry of ["traces", "videos", "logs", "results.json", "SUMMARY.md"])
    rmSync(join(out, entry), { recursive: true, force: true });
  mkdirSync(join(out, "logs"), { recursive: true });
  const startedAt = new Date().toISOString();
  const loadStart = loadavg();
  const auth = { url: NO_AUTH_API, stop: async () => undefined };
  const results: ScenarioResult[] = [];
  try {
    for (const scenario of scenarios) {
      const attempts: ScenarioResult[] = [];
      for (let attempt = 0; attempt < runs; attempt += 1) {
        logger.info(`${scenario.id}: measuring (run ${attempt + 1}/${runs})`);
        attempts.push(await runScenarioSafely(scenario, "measure", scale, out, auth.url, attempt));
      }
      // With several runs, keep the median run by renderer busy time (all traces stay on disk).
      const sorted = [...attempts].sort(
        (left, right) => (left.traceSummary?.rendererMainBusyMs ?? 0) - (right.traceSummary?.rendererMainBusyMs ?? 0),
      );
      const chosen = sorted[Math.floor((sorted.length - 1) / 2)] ?? attempts[0];
      if (!chosen) continue;
      if (!flag("no-record")) {
        logger.info(`${scenario.id}: recording`);
        const recorded = await runScenarioSafely(scenario, "record", scale, out, auth.url, 0);
        chosen.video = recorded.video;
        if (recorded.error) chosen.log.push(`recording pass: ${recorded.error}`);
        for (const [key, value] of Object.entries(recorded.values))
          if (key.startsWith("video.")) chosen.values[key] = value;
      }
      results.push(chosen);
      const partial = summaryRun();
      writeFileSync(join(out, "results.json"), `${JSON.stringify(partial, null, 2)}\n`);
    }
  } finally {
    await auth.stop();
  }
  const final = summaryRun();
  writeFileSync(join(out, "results.json"), `${JSON.stringify(final, null, 2)}\n`);
  writeFileSync(join(out, "SUMMARY.md"), renderSummary(final, out, compare));
  logger.info(`results: ${join(out, "SUMMARY.md")}`);

  function summaryRun(): RunResults {
    const manifest = readManifest(join(templateRoot(scale), MANIFEST_FILE));
    let commit = "";
    let dirty = false;
    try {
      const marker = BuildMarker.parse(JSON.parse(readFileSync(join(PROJECT_ROOT, "out", "perf-build.json"), "utf8")));
      commit = marker.commit;
      dirty = marker.dirty;
    } catch {
      commit = git(["rev-parse", "HEAD"]);
    }
    return {
      label: label ?? "",
      scale,
      startedAt,
      finishedAt: new Date().toISOString(),
      commit,
      dirty,
      machine: {
        cpus: cpus().length,
        memoryGb: Math.round(totalmem() / 1024 ** 3),
        loadAverageStart: loadStart,
        loadAverageEnd: loadavg(),
        viewport:
          results.map((result) => result.values.viewport).find((value): value is string => typeof value === "string") ??
          null,
      },
      seed: manifest.counts,
      scenarios: results,
    };
  }
}

if (import.meta.main) {
  const release = acquireHarnessLock("run.ts");
  try {
    await main();
  } finally {
    release();
  }
  process.exit(0);
}
