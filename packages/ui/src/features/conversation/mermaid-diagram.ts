import {
  type MermaidRenderRequest,
  type MermaidRenderResult,
  type MermaidSvgSize,
  mermaidSvgSize,
  sizedMermaidSvg,
} from "@openbot/contracts/chat-preview";
import type { DocumentColorScheme } from "../../document-color-scheme";
import type { MermaidSvgRenderer } from "./mermaid-render-core";

export type MermaidRenderHost = (request: MermaidRenderRequest) => Promise<MermaidRenderResult>;

export interface ReadyMermaidDiagram {
  readonly status: "ready";
  readonly key: string;
  readonly svg: string;
  readonly url: string;
  readonly width: number;
  readonly height: number;
}

export type MermaidDiagram =
  | ReadyMermaidDiagram
  | { status: "unavailable" }
  | { status: "timeout" }
  | { status: "too-large" }
  | { status: "invalid"; message: string };

export const MERMAID_SOURCE_LIMIT = 50_000;

export const MERMAID_PRIORITY = { visible: 0, near: 1, background: 2 } as const;

export interface MermaidTicket {
  readonly promise: Promise<MermaidDiagram>;
  prioritize(priority: number): void;
  cancel(): void;
}

interface Entry {
  key: string;
  source: string;
  scheme: DocumentColorScheme;
  result: MermaidDiagram | undefined;
  promise: Promise<MermaidDiagram>;
  settle: (result: MermaidDiagram) => void;
  bytes: number;
  refs: number;
  url: string | undefined;
}

interface Job {
  entry: Entry;
  seq: number;
  priorities: Map<symbol, number>;
}

const CACHE_BYTE_BUDGET = 32 * 1024 * 1024;
const LOCAL_TIMEOUT_MS = 8_000;
const SIZE_MEMORY_LIMIT = 2_000;
const SIZE_STORAGE_KEY = "openbot.mermaidSizes.v1";
const DRAWING_STORAGE_KEY = "openbot.mermaidDrawing.v1";
// Fork #174: v1 also holds diagrams that only timed out because the diagram window ran at background priority.
const HUNG_STORAGE_KEY = "openbot.mermaidHung.v2";
const OLD_HUNG_STORAGE_KEYS = ["openbot.mermaidHung.v1"];
const HUNG_LIMIT = 50;
const FALLBACK_SIZE: MermaidSvgSize = { width: 600, height: 400 };

let host: MermaidRenderHost | undefined;
let localRenderer: Promise<MermaidSvgRenderer> | undefined;
const entries = new Map<string, Entry>();
let cachedBytes = 0;
const queue: Job[] = [];
let jobCount = 0;
let pumping = false;

/** Fork (docs/fork/FEATURES.md, "perf-scroll"): diagrams are drawn off the app's main thread (the hidden render window). */
export function mermaidDrawsOffThread(): boolean {
  return host !== undefined;
}

export function setMermaidRenderHost(next: MermaidRenderHost | undefined): void {
  host = next;
}

function cacheKey(source: string, scheme: DocumentColorScheme): string {
  return `${scheme}\n${source}`;
}

function touch(entry: Entry): void {
  entries.delete(entry.key);
  entries.set(entry.key, entry);
}

function entryUrl(entry: Entry, svg: string): string {
  entry.url ??=
    typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))
      : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  return entry.url;
}

function revoke(entry: Entry): void {
  if (entry.url?.startsWith("blob:")) URL.revokeObjectURL(entry.url);
  entry.url = undefined;
}

function drop(entry: Entry): void {
  if (entries.get(entry.key) !== entry) return;
  entries.delete(entry.key);
  cachedBytes -= entry.bytes;
  revoke(entry);
}

function evict(): void {
  for (const entry of entries.values()) {
    if (cachedBytes <= CACHE_BYTE_BUDGET) return;
    if (entry.refs > 0 || entry.result === undefined) continue;
    drop(entry);
  }
}

function newEntry(source: string, scheme: DocumentColorScheme): Entry {
  let settle: (result: MermaidDiagram) => void = () => undefined;
  const promise = new Promise<MermaidDiagram>((resolve) => {
    settle = resolve;
  });
  const entry: Entry = {
    key: cacheKey(source, scheme),
    source,
    scheme,
    result: undefined,
    promise,
    settle,
    bytes: 0,
    refs: 0,
    url: undefined,
  };
  entries.set(entry.key, entry);
  return entry;
}

function readyDiagram(entry: Entry, rendered: string): ReadyMermaidDiagram {
  const svg = sizedMermaidSvg(rendered);
  const size = mermaidSvgSize(svg) ?? FALLBACK_SIZE;
  rememberMermaidSize(entry.source, size);
  entry.bytes = svg.length * 3;
  return {
    status: "ready",
    key: entry.key,
    svg,
    get url() {
      return entryUrl(entry, svg);
    },
    width: size.width,
    height: size.height,
  };
}

function settleEntry(entry: Entry, result: MermaidRenderResult): void {
  const diagram: MermaidDiagram = result.status === "ready" ? readyDiagram(entry, result.svg) : result;
  if (result.status === "invalid") entry.bytes = result.message.length * 2;
  entry.result = diagram;
  if (entries.get(entry.key) === entry) {
    cachedBytes += entry.bytes;
    if (result.status === "unavailable") drop(entry);
    else evict();
  }
  entry.settle(diagram);
}

export function cachedMermaidDiagram(source: string, scheme: DocumentColorScheme): MermaidDiagram | undefined {
  const entry = entries.get(cacheKey(source, scheme));
  if (!entry?.result) return undefined;
  touch(entry);
  return entry.result;
}

export function retainMermaidDiagram(diagram: ReadyMermaidDiagram): () => void {
  const entry = entries.get(diagram.key);
  if (!entry || entry.result !== diagram) return () => undefined;
  entry.refs += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entry.refs -= 1;
    if (entry.refs === 0) evict();
  };
}

export function forgetMermaidDiagram(source: string, scheme: DocumentColorScheme): void {
  forgetHung(source);
  const entry = entries.get(cacheKey(source, scheme));
  if (entry?.result && entry.result.status !== "ready") drop(entry);
}

export function requestMermaidDiagram(
  source: string,
  scheme: DocumentColorScheme,
  priority: number = MERMAID_PRIORITY.visible,
): MermaidTicket {
  if (source.length > MERMAID_SOURCE_LIMIT) {
    return { promise: Promise.resolve({ status: "too-large" }), prioritize: () => undefined, cancel: () => undefined };
  }
  const existing = entries.get(cacheKey(source, scheme));
  if (existing?.result) {
    touch(existing);
    return { promise: Promise.resolve(existing.result), prioritize: () => undefined, cancel: () => undefined };
  }
  const entry = existing ?? newEntry(source, scheme);
  const queuedJob = () => queue.find((candidate) => candidate.entry === entry);
  let job = queuedJob();
  if (!job && !existing) {
    jobCount += 1;
    job = { entry, seq: jobCount, priorities: new Map() };
    queue.push(job);
  }
  const ticket = Symbol("mermaid-ticket");
  job?.priorities.set(ticket, priority);
  void pump();
  return {
    promise: entry.promise,
    prioritize: (next) => {
      const queued = queuedJob();
      if (queued?.priorities.has(ticket)) queued.priorities.set(ticket, next);
    },
    cancel: () => {
      const queued = queuedJob();
      if (!queued?.priorities.delete(ticket) || queued.priorities.size > 0) return;
      queue.splice(queue.indexOf(queued), 1);
      if (entries.get(entry.key) === entry && entry.result === undefined) entries.delete(entry.key);
    },
  };
}

export function mermaidDiagram(source: string, scheme: DocumentColorScheme): Promise<MermaidDiagram> {
  return requestMermaidDiagram(source, scheme).promise;
}

function nextJob(): Job | undefined {
  let best: Job | undefined;
  let bestPriority = Number.POSITIVE_INFINITY;
  for (const job of queue) {
    const priority = Math.min(...job.priorities.values());
    if (priority < bestPriority || (priority === bestPriority && best !== undefined && job.seq > best.seq)) {
      best = job;
      bestPriority = priority;
    }
  }
  if (best) queue.splice(queue.indexOf(best), 1);
  return best;
}

function highestQueuedPriority(): number {
  let best = Number.POSITIVE_INFINITY;
  for (const job of queue) {
    for (const priority of job.priorities.values()) {
      if (priority < best) best = priority;
    }
  }
  return best;
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function shouldYieldBeforeNext(): boolean {
  return !host || highestQueuedPriority() > MERMAID_PRIORITY.visible;
}

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    // Let same-tick request/prioritize/cancel calls settle before selecting the first job.
    await Promise.resolve();
    if (queue.length > 0 && shouldYieldBeforeNext()) await yieldToMain();
    for (let job = nextJob(); job; job = nextJob()) {
      settleEntry(job.entry, await draw(job.entry.source, job.entry.scheme));
      if (queue.length > 0 && shouldYieldBeforeNext()) await yieldToMain();
    }
  } finally {
    pumping = false;
  }
}

async function draw(source: string, scheme: DocumentColorScheme): Promise<MermaidRenderResult> {
  if (hungSources().includes(sourceHash(source))) return { status: "timeout" };
  if (host) {
    let result = await host({ source, scheme }).catch(() => undefined);
    // Fork #174: one timeout can be a busy Mac; the host starts a fresh diagram window, so try once more.
    if (result?.status === "timeout") result = await host({ source, scheme }).catch(() => undefined);
    if (result?.status === "timeout") rememberHung(sourceHash(source));
    if (result && result.status !== "unavailable") return result;
  }
  const store = storage();
  try {
    store?.setItem(DRAWING_STORAGE_KEY, sourceHash(source));
  } catch {}
  try {
    const result = await drawInDocument(source, scheme);
    if (result.status === "timeout") rememberHung(sourceHash(source));
    return result;
  } finally {
    store?.removeItem(DRAWING_STORAGE_KEY);
  }
}

let hungCache: string[] | undefined;

function hungSources(): string[] {
  if (hungCache !== undefined) return hungCache;
  try {
    const saved = JSON.parse(storage()?.getItem(HUNG_STORAGE_KEY) ?? "[]");
    hungCache = Array.isArray(saved) ? saved.filter((item): item is string => typeof item === "string") : [];
  } catch {
    hungCache = [];
  }
  return hungCache;
}

function writeHung(hung: readonly string[]): void {
  const next = hung.slice(-HUNG_LIMIT);
  hungCache = next;
  try {
    storage()?.setItem(HUNG_STORAGE_KEY, JSON.stringify(next));
  } catch {}
}

function rememberHung(hash: string): void {
  writeHung([...hungSources().filter((item) => item !== hash), hash]);
}

function forgetHung(source: string): void {
  const hash = sourceHash(source);
  const hung = hungSources();
  if (hung.includes(hash)) writeHung(hung.filter((item) => item !== hash));
}

function rememberUnfinishedDraw(): void {
  const store = storage();
  try {
    for (const key of OLD_HUNG_STORAGE_KEYS) store?.removeItem(key);
  } catch {}
  const unfinished = store?.getItem(DRAWING_STORAGE_KEY);
  if (!store || !unfinished) return;
  store.removeItem(DRAWING_STORAGE_KEY);
  rememberHung(unfinished);
}

rememberUnfinishedDraw();

export function mermaidSourceKey(source: string): string {
  return sourceHash(source);
}

export function isMermaidSourceHung(source: string): boolean {
  return hungSources().includes(sourceHash(source));
}

function loadLocalRenderer(): Promise<MermaidSvgRenderer> {
  localRenderer ??= Promise.all([import("mermaid"), import("./mermaid-render-core")]).then(
    ([{ default: api }, { createMermaidSvgRenderer }]) => createMermaidSvgRenderer(api),
    (error: unknown) => {
      localRenderer = undefined;
      throw error;
    },
  );
  return localRenderer;
}

async function drawInDocument(source: string, scheme: DocumentColorScheme): Promise<MermaidRenderResult> {
  let render: MermaidSvgRenderer;
  try {
    render = await loadLocalRenderer();
  } catch {
    return { status: "unavailable" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<MermaidRenderResult>((resolve) => {
    timer = setTimeout(() => resolve({ status: "timeout" }), LOCAL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([render(source, scheme), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const sizeMemory = new Map<string, MermaidSvgSize>();
let sizesLoaded = false;
let sizesSaveTimer: ReturnType<typeof setTimeout> | undefined;

function sourceHash(source: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(36)}.${source.length.toString(36)}`;
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function loadSizes(): void {
  if (sizesLoaded) return;
  sizesLoaded = true;
  try {
    const saved = JSON.parse(storage()?.getItem(SIZE_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(saved)) return;
    for (const item of saved) {
      if (!Array.isArray(item)) continue;
      const [hash, width, height] = item;
      if (
        typeof hash === "string" &&
        typeof width === "number" &&
        typeof height === "number" &&
        width > 0 &&
        height > 0
      ) {
        sizeMemory.set(hash, { width, height });
      }
    }
  } catch {
    sizeMemory.clear();
  }
}

function saveSizesSoon(): void {
  if (sizesSaveTimer !== undefined) return;
  sizesSaveTimer = setTimeout(() => {
    sizesSaveTimer = undefined;
    writeSizes();
  }, 2_000);
}

function writeSizes(): void {
  const rows = JSON.stringify([...sizeMemory].map(([hash, size]) => [hash, size.width, size.height]));
  try {
    storage()?.setItem(SIZE_STORAGE_KEY, rows);
  } catch {
    return;
  }
}

function rememberMermaidSize(source: string, size: MermaidSvgSize): void {
  loadSizes();
  const hash = sourceHash(source);
  const known = sizeMemory.get(hash);
  sizeMemory.delete(hash);
  sizeMemory.set(hash, size);
  while (sizeMemory.size > SIZE_MEMORY_LIMIT) {
    const oldest = sizeMemory.keys().next();
    if (oldest.done) break;
    sizeMemory.delete(oldest.value);
  }
  if (known?.width !== size.width || known.height !== size.height) saveSizesSoon();
}

export function rememberedMermaidSize(source: string): MermaidSvgSize | null {
  loadSizes();
  return sizeMemory.get(sourceHash(source)) ?? null;
}

export function mermaidCacheStats(): { entries: number; bytes: number; queued: number; retained: number } {
  let retained = 0;
  for (const entry of entries.values()) if (entry.refs > 0) retained += 1;
  return { entries: entries.size, bytes: cachedBytes, queued: queue.length, retained };
}
