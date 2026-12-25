import { createHash } from "node:crypto";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { isString } from "@openbot/contracts/runtime-values";

const PROVIDER_ID = /^([a-z]{1,16})_(.*)$/su;
const HEX = /^[0-9a-f]+$/u;
export const SHORT_MESSAGE_ID = /^[a-z]{1,16}_x?[0-9a-f]{64}$/u;

export function shortMessageId(id: string): string {
  if (id.length <= INPUT_LIMITS.identifier) return id;
  const [, kind = "id", rest = ""] = PROVIDER_ID.exec(id) ?? [];
  return `${kind}_${HEX.test(rest) ? "" : "x"}${createHash("sha256").update(id).digest("hex")}`;
}

export function withShortItemId<T extends { id?: unknown } | null>(item: T): T {
  if (!isString(item?.id) || item.id.length <= INPUT_LIMITS.identifier) return item;
  return { ...item, id: shortMessageId(item.id) };
}
