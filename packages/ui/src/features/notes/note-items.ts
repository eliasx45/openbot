/**
 * Fork (WP-NOTES): a live cache of the planner items a note shows (task, event and note lines, mentions).
 * Node views read one key each; reads are batched into one `items` request per microtask, and a
 * `planner-changed` event refreshes only the items it names. Nothing here is proportional to the note size.
 */
import type { PlannerEntity, PlannerItem, PlannerItemRef } from "@openbot/contracts/planner";
import { type Accessor, createSignal, runWithOwner } from "solid-js";
import type { NotesHost } from "./notes-host";

type Entry = { read: Accessor<PlannerItem | null | undefined>; write: (item: PlannerItem | null) => void };

export class NoteItems {
  readonly #host: NotesHost;
  readonly #entries = new Map<string, Entry>();
  readonly #pending = new Map<string, PlannerItemRef>();
  readonly #known = new Map<string, PlannerItem | null>();
  readonly #listeners = new Set<(key: string, item: PlannerItem | null) => void>();
  #scheduled = false;
  #stop: () => void;

  constructor(host: NotesHost) {
    this.#host = host;
    this.#stop = host.onChanged((event) => {
      const refs = event.refs.filter((ref) => this.#entries.has(key(ref.entity, ref.id)));
      for (const ref of refs) this.#queue(ref);
    });
  }

  /** The item, `undefined` while it loads, `null` when it is gone. Reactive. */
  get(entity: PlannerEntity, id: string): PlannerItem | null | undefined {
    return this.#entry(entity, id).read();
  }

  /** The last known item without subscribing (for serialising). */
  peek(entity: PlannerEntity, id: string): PlannerItem | null | undefined {
    return this.#known.get(key(entity, id));
  }

  /** Puts a freshly written item in at once (an optimistic tick, a created task). */
  set(entity: PlannerEntity, id: string, item: PlannerItem | null): void {
    this.#store(key(entity, id), item);
  }

  refresh(entity: PlannerEntity, id: string): void {
    this.#queue({ entity, id });
  }

  onItem(listener: (key: string, item: PlannerItem | null) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    this.#stop();
    this.#listeners.clear();
  }

  #entry(entity: PlannerEntity, id: string): Entry {
    const name = key(entity, id);
    let entry = this.#entries.get(name);
    if (!entry) {
      // Owned by no scope: entries outlive the node view that first asked for them.
      const [read, write] = runWithOwner(null, () =>
        createSignal<PlannerItem | null | undefined>(this.#known.get(name), { equals: false }),
      );
      entry = { read, write: (item) => write(() => item) };
      this.#entries.set(name, entry);
      if (!this.#known.has(name)) this.#queue({ entity, id });
    }
    return entry;
  }

  #queue(ref: PlannerItemRef): void {
    this.#pending.set(key(ref.entity, ref.id), ref);
    if (this.#scheduled) return;
    this.#scheduled = true;
    queueMicrotask(() => void this.#load());
  }

  async #load(): Promise<void> {
    this.#scheduled = false;
    const refs = [...this.#pending.values()];
    this.#pending.clear();
    if (refs.length === 0) return;
    for (let start = 0; start < refs.length; start += 400) {
      const batch = refs.slice(start, start + 400);
      const items = await this.#host.items(batch).catch(() => null);
      if (!items) continue;
      const found = new Map(items.map((item) => [key(entityOf(item), item.id), item]));
      for (const ref of batch) {
        const name = key(ref.entity, ref.id);
        const item = found.get(name) ?? null;
        this.#store(name, item && !item.trashedAt ? item : null);
      }
    }
  }

  #store(name: string, item: PlannerItem | null): void {
    this.#known.set(name, item);
    this.#entries.get(name)?.write(item);
    for (const listener of this.#listeners) listener(name, item);
  }
}

function key(entity: PlannerEntity, id: string): string {
  return `${entity}:${id}`;
}

function entityOf(item: PlannerItem): PlannerEntity {
  if ("drafts" in item) return "task";
  if ("start" in item) return "event";
  if ("bodyMd" in item) return "note";
  return "view";
}
