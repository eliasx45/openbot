import {
  VAULT_NOTES_LIMIT,
  VAULT_PASSWORD_LIMIT,
  VAULT_TEXT_LIMIT,
  type VaultItemSummary,
} from "@openbot/contracts/ipc";
import { VAULT_V5_WIRE_ITEM_LIMIT } from "@openbot/contracts/team-protocol/vault-v5";
import { TEAM_PROTOCOL_V2_MAX_JSON_FRAME_BYTES } from "@openbot/contracts/team-protocol/webrtc-framing";
import { vaultAddressListKey, vaultWebAddressList } from "@openbot/contracts/vault-website";
import { type CsvLogin, parseLoginCsv } from "./vault-csv";
import { type VaultCsvImportCount, vaultCsvParts } from "./vault-csv-parts";

const EXPECTED_LIST_BYTES = Math.floor(TEAM_PROTOCOL_V2_MAX_JSON_FRAME_BYTES * 0.75);
const LARGEST_LIST_BYTES = Math.floor(TEAM_PROTOCOL_V2_MAX_JSON_FRAME_BYTES * 0.9);
const NEW_ITEM_ID = "00000000-0000-4000-8000-000000000000";

type Items = readonly VaultItemSummary[];

function accountKey(website: string, username: string): string {
  return JSON.stringify([vaultAddressListKey(website), username]);
}

function importedItems(logins: readonly CsvLogin[]): VaultItemSummary[] {
  const items = new Map<string, VaultItemSummary>();
  for (const { website: addresses, username, password, notes } of logins) {
    const website = vaultWebAddressList(addresses);
    const valid =
      website.length > 0 &&
      password.trim().length > 0 &&
      website.length <= VAULT_TEXT_LIMIT &&
      username.length <= VAULT_TEXT_LIMIT &&
      password.length <= VAULT_PASSWORD_LIMIT;
    const key = JSON.stringify([accountKey(website, username), password]);
    if (!valid || items.has(key)) continue;
    items.set(key, {
      id: NEW_ITEM_ID,
      kind: "login",
      website,
      username,
      notes: notes.slice(0, VAULT_NOTES_LIMIT),
      hasPassword: true,
      hasTwoStep: true,
    });
  }
  return [...items.values()];
}

function listFits(saved: Items, added: Items, bytes: number): boolean {
  if (added.length === 0) return true;
  const items = [...saved, ...added];
  return (
    items.length <= VAULT_V5_WIRE_ITEM_LIMIT && new TextEncoder().encode(JSON.stringify(items)).byteLength <= bytes
  );
}

function vaultImportFits(saved: Items, logins: readonly CsvLogin[]): boolean {
  const savedCounts = new Map<string, number>();
  for (const item of saved) {
    if (item.kind !== "login") continue;
    const key = accountKey(item.website, item.username);
    savedCounts.set(key, (savedCounts.get(key) ?? 0) + 1);
  }
  const added = importedItems(logins).filter((item) => {
    if (item.kind !== "login") return true;
    const key = accountKey(item.website, item.username);
    const left = savedCounts.get(key) ?? 0;
    savedCounts.set(key, left - 1);
    return left <= 0;
  });
  return listFits(saved, added, EXPECTED_LIST_BYTES);
}

function smallerParts(part: string): readonly string[] | null {
  for (const limit of [Math.ceil(part.length * 0.6), part.length - 1]) {
    const split = vaultCsvParts(part, limit);
    if (split.kind === "parts") return split.parts;
  }
  return null;
}

export async function importVaultCsvParts(
  parts: readonly string[],
  host: {
    readonly list: () => Promise<Items>;
    readonly importPart: (csv: string) => Promise<VaultCsvImportCount>;
    readonly listTooLarge: (imported: number) => Error;
    readonly stoppedAfter: (imported: number, cause: unknown) => unknown;
  },
): Promise<VaultCsvImportCount> {
  const total = { imported: 0, skipped: 0 };
  const queue = [...parts];
  const checked = parts.length > 1;
  let saved = checked ? await host.list() : [];
  if (
    checked &&
    !vaultImportFits(
      saved,
      parts.flatMap((part) => parseLoginCsv(part).logins),
    )
  )
    throw host.listTooLarge(0);
  for (let part = queue.shift(); part !== undefined; part = queue.shift()) {
    const { logins } = parseLoginCsv(part);
    if (checked && !listFits(saved, importedItems(logins), LARGEST_LIST_BYTES)) {
      const smaller = smallerParts(part);
      if (!smaller) throw host.listTooLarge(total.imported);
      queue.unshift(...smaller);
      continue;
    }
    try {
      const { imported, skipped } = await host.importPart(part);
      total.imported += imported;
      total.skipped += skipped;
      if (queue.length > 0 && imported > 0) saved = await host.list();
    } catch (cause) {
      throw total.imported > 0 ? host.stoppedAfter(total.imported, cause) : cause;
    }
  }
  return total;
}
