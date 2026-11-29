import { type DynamicRecord, isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { AgentMessage } from "@openbot/ui/data";

// Fork (docs/fork/FEATURES.md, perf F4): timeline memos keep their last value while it is the same.

export function sameItems<T>(left: readonly T[] | undefined, right: readonly T[] | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (!Object.is(left[index], right[index])) return false;
  return true;
}

export function sameSet<T>(left: ReadonlySet<T> | undefined, right: ReadonlySet<T> | undefined): boolean {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

export function sameMap<K, V>(
  left: ReadonlyMap<K, V> | undefined,
  right: ReadonlyMap<K, V> | undefined,
  sameValue: (left: V, right: V) => boolean = Object.is,
): boolean {
  if (left === right) return true;
  if (!left || !right || left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (!right.has(key)) return false;
    const other = right.get(key);
    if (other === undefined ? value !== undefined : !sameValue(value, other)) return false;
  }
  return true;
}

function plainObject(value: unknown): value is DynamicRecord {
  if (!isDynamicRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function sameValue(left: unknown, right: unknown, depth = 4): boolean {
  if (Object.is(left, right)) return true;
  if (depth === 0) return false;
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((item, index) => sameValue(item, right[index], depth - 1));
  if (!plainObject(left) || !plainObject(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key], depth - 1));
}

export function reuseRows<T extends AgentMessage>(previous: T[] | undefined, next: T[]): T[] {
  if (!previous || previous.length === 0) return next;
  const byId = new Map<string, T>();
  for (const row of previous) byId.set(row.id, row);
  let changed = previous.length !== next.length;
  for (let index = 0; index < next.length; index += 1) {
    const row = next[index];
    if (!row) continue;
    const old = byId.get(row.id);
    if (old !== undefined && old !== row && sameValue(old, row)) next[index] = old;
    if (next[index] !== previous[index]) changed = true;
  }
  return changed ? next : previous;
}
