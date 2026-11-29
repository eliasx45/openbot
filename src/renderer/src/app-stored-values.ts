import type { AgentMessage, AgentProfile } from "@openbot/ui/data";
import { createStore } from "solid-js";

type StoredValue = AgentProfile | AgentMessage;
type StoredSetter = (value: StoredValue) => void;

const storeSetters = new WeakMap<object, StoredSetter>();
/**
 * Fork (perf F5): the value each stored message was last set from. A caller that holds a projected row
 * which never changes (projectedAgentMessage) can tell that the store still holds that row and skip
 * comparing them. Every write goes through createStoredMessage or updateStored, so a write from
 * anywhere else (a streamed delta, a page) replaces the entry.
 */
const storedSources = new WeakMap<object, StoredValue>();

function isAgentProfile(value: StoredValue): value is AgentProfile {
  return "avatarSeed" in value;
}

function replaceFields<T extends object>(current: T, next: T): void {
  for (const key of Object.keys(current)) {
    if (!Object.hasOwn(next, key)) Reflect.deleteProperty(current, key);
  }
  Object.assign(current, next);
}

export function createStoredProfile(value: AgentProfile): AgentProfile {
  const initial = Object.assign({}, value);
  const [store, setStore] = createStore(initial);
  storeSetters.set(store, (next) => {
    if (isAgentProfile(next)) {
      setStore((current) => {
        replaceFields(current, next);
      });
    }
  });
  return store;
}

export function createStoredMessage(value: AgentMessage, source: AgentMessage = value): AgentMessage {
  const initial = Object.assign({}, value);
  const [store, setStore] = createStore(initial);
  storeSetters.set(store, (next) => {
    if (!isAgentProfile(next)) {
      setStore((current) => {
        replaceFields(current, next);
      });
    }
  });
  storedSources.set(store, source);
  return store;
}

export function updateStored(store: StoredValue, value: StoredValue, source: StoredValue = value): void {
  const setter = storeSetters.get(store);
  if (!setter) return;
  setter(value);
  storedSources.set(store, source);
}

/** Whether a stored message was last set from `source` (see storedSources). */
export function storedFrom(store: StoredValue, source: StoredValue): boolean {
  return storedSources.get(store) === source;
}

/** Records that a stored message equals `source`, after a caller compared them. */
export function markStoredFrom(store: StoredValue, source: StoredValue): void {
  if (storeSetters.has(store)) storedSources.set(store, source);
}
