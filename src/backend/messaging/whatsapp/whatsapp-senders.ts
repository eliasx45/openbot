import { randomInt } from "node:crypto";
import { MESSAGING_LIMITS, type MessagingStatusTexts, type WhatsAppPairingRequest } from "@openbot/contracts/ipc";

const PAIRING_REQUEST_TTL_MS = 60 * 60 * 1000;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface WhatsAppSenderRules {
  statusTexts?: MessagingStatusTexts | undefined;
  ownNumber: boolean;
  contacts: ReadonlyMap<string, string>;
  groups: ReadonlySet<string>;
  /**
   * Fork (#68): the watched contacts, phone number in digits to the name the owner gave. OpenBot reads
   * their direct chat silently and never writes to it. A number here never counts as an allowed contact.
   */
  watched?: ReadonlyMap<string, string>;
  readOnly: ReadonlySet<string>;
  everyMessage: ReadonlySet<string>;
}

export type SenderDecision =
  | { type: "allow" }
  | { type: "pair" }
  | { type: "watch"; number: string }
  | { type: "save" }
  | { type: "ignore" };

export interface SenderFacts {
  isGroup: boolean;
  chatJid: string;
  authorNumber: string | null;
  contactNumber: string | null;
  isSelfChat: boolean;
  fromMe: boolean;
  /**
   * Fork (#68): the phone number of the other person of a direct chat, also for the owner's own
   * messages in it. Null in a group, in the owner's own chat, or when it is not known.
   */
  chatNumber?: string | null;
}

export function senderDecision(rules: WhatsAppSenderRules, facts: SenderFacts): SenderDecision {
  if (facts.isSelfChat) return { type: "allow" };
  // Fork (#68): before the owner's own messages, which in a watched chat are context too.
  const watched = !facts.isGroup && facts.chatNumber ? watchedNumber(rules, facts.chatNumber) : null;
  if (watched) return { type: "watch", number: watched };
  const allowedGroup = facts.isGroup && rules.groups.has(facts.chatJid);
  const allowedContact = !facts.isGroup && facts.contactNumber !== null && allowsContact(rules, facts.contactNumber);
  if (facts.fromMe && !allowedGroup) return allowedContact ? { type: "save" } : { type: "ignore" };
  if (facts.isGroup) {
    if (!allowedGroup) return { type: "ignore" };
    return rules.readOnly.has(facts.chatJid) ? { type: "save" } : { type: "allow" };
  }
  if (facts.authorNumber && allowsContact(rules, facts.authorNumber))
    return readOnlyContact(rules, facts.authorNumber) ? { type: "save" } : { type: "allow" };
  if (rules.ownNumber || !facts.authorNumber) return { type: "ignore" };
  return { type: "pair" };
}

export function answersEveryMessage(rules: WhatsAppSenderRules, groupJid: string): boolean {
  return rules.everyMessage.has(groupJid) && !rules.readOnly.has(groupJid);
}

export function isReadOnlyChat(rules: WhatsAppSenderRules, chatJid: string): boolean {
  const [user = "", domain] = chatJid.split("@");
  if (domain === "g.us") return rules.readOnly.has(chatJid);
  return readOnlyContact(rules, user.split(":")[0] ?? "");
}

function readOnlyContact(rules: WhatsAppSenderRules, number: string): boolean {
  return whatsAppNumberForms(number).some((form) => rules.readOnly.has(form));
}

export function whatsAppNumberForms(number: string): string[] {
  const brazil = /^55([1-9]{2})(9?)([6-9][0-9]{7})$/u.exec(number);
  if (brazil) {
    const [, area, nine, local] = brazil;
    return [number, nine ? `55${area}${local}` : `55${area}9${local}`];
  }
  const mexico = /^52(1?)([2-9][0-9]{9})$/u.exec(number);
  if (!mexico) return [number];
  const [, one, local] = mexico;
  return [number, one ? `52${local}` : `521${local}`];
}

export function lacksCountryCode(number: string): boolean {
  return number.startsWith("0");
}

export function allowsContact(rules: WhatsAppSenderRules, number: string): boolean {
  if (watchedNumber(rules, number)) return false;
  return whatsAppNumberForms(number).some((form) => rules.contacts.has(form));
}

export function watchedNumber(rules: WhatsAppSenderRules, number: string): string | null {
  const watched = rules.watched;
  if (!watched?.size) return null;
  return whatsAppNumberForms(number).find((form) => watched.has(form)) ?? null;
}

export function contactName(rules: WhatsAppSenderRules, number: string): string | null {
  for (const form of whatsAppNumberForms(number)) {
    const name = rules.contacts.get(form);
    if (name) return name;
  }
  return null;
}

export class WhatsAppPairingRequests {
  readonly #requests = new Map<string, WhatsAppPairingRequest[]>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  list(workspaceId: string): WhatsAppPairingRequest[] {
    const now = this.#now();
    const live = (this.#requests.get(workspaceId) ?? []).filter((request) => Date.parse(request.expiresAt) > now);
    this.#requests.set(workspaceId, live);
    return live;
  }

  request(workspaceId: string, senderId: string, name: string): { code: string; created: boolean } | null {
    const live = this.list(workspaceId);
    const existing = live.find((request) => request.senderId === senderId);
    if (existing) return { code: existing.code, created: false };
    if (live.length >= MESSAGING_LIMITS.pendingRequests) return null;
    const request: WhatsAppPairingRequest = {
      code: newCode(),
      senderId,
      name: name.slice(0, MESSAGING_LIMITS.name) || senderId,
      expiresAt: new Date(this.#now() + PAIRING_REQUEST_TTL_MS).toISOString(),
    };
    this.#requests.set(workspaceId, [...live, request]);
    return { code: request.code, created: true };
  }

  take(workspaceId: string, code: string): WhatsAppPairingRequest | null {
    const live = this.list(workspaceId);
    const found = live.find((request) => request.code === code) ?? null;
    if (found)
      this.#requests.set(
        workspaceId,
        live.filter((request) => request !== found),
      );
    return found;
  }

  clear(workspaceId: string): void {
    this.#requests.delete(workspaceId);
  }
}

function newCode(): string {
  return Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
}
