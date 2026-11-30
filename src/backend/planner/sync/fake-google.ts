/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): a Google Calendar that lives in memory and answers the
 * few Calendar API v3 calls the sync makes (calendar list, events list with paging, insert, patch, delete,
 * Meet rooms). Unit tests use it directly; `scripts/fork/planner-sync/google-mock.ts` serves it over HTTP for
 * the end-to-end check. No real Google account is ever written.
 */

import { randomBytes } from "node:crypto";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { GoogleAccount, GoogleCalendarApi, GoogleRequest, GoogleResponse } from "./google-api";

export interface FakeGoogleCalendarEntry {
  id: string;
  summary: string;
  backgroundColor: string;
  accessRole: "owner" | "writer" | "reader";
  primary?: boolean;
}

export type FakeGoogleEvent = DynamicRecord & { readonly id: string; readonly updated: string };

interface FakeAccount {
  label: string;
  calendars: FakeGoogleCalendarEntry[];
  events: Map<string, FakeGoogleEvent[]>;
}

export class FakeGoogle implements GoogleCalendarApi {
  readonly #accounts = new Map<string, FakeAccount>();
  /** Every request, for tests: `GET /calendar/v3/...`. */
  readonly log: string[] = [];
  pageSize = 250;

  addAccount(id: string, label: string, calendars: FakeGoogleCalendarEntry[]): void {
    this.#accounts.set(id, { label, calendars, events: new Map(calendars.map((calendar) => [calendar.id, []])) });
  }

  removeAccount(id: string): void {
    this.#accounts.delete(id);
  }

  events(accountId: string, calendarId: string): FakeGoogleEvent[] {
    return this.#accounts.get(accountId)?.events.get(calendarId) ?? [];
  }

  /** An event made "in Google Calendar". */
  put(accountId: string, calendarId: string, event: DynamicRecord): FakeGoogleEvent {
    const list = this.#list(accountId, calendarId);
    const id = isString(event.id) ? event.id : randomBytes(10).toString("hex");
    const saved: FakeGoogleEvent = { status: "confirmed", ...event, id, updated: new Date().toISOString() };
    const index = list.findIndex((entry) => entry.id === id);
    if (index >= 0) list[index] = saved;
    else list.push(saved);
    return saved;
  }

  #list(accountId: string, calendarId: string): FakeGoogleEvent[] {
    const account = this.#accounts.get(accountId);
    if (!account) throw new Error(`No fake Google account ${accountId}.`);
    let list = account.events.get(calendarId);
    if (!list) {
      list = [];
      account.events.set(calendarId, list);
    }
    return list;
  }

  available() {
    return { available: true };
  }

  async accounts(): Promise<GoogleAccount[]> {
    return [...this.#accounts].map(([id, account]) => ({ id, label: account.label }));
  }

  async connect() {
    return { url: "https://accounts.google.com/fake-connect" };
  }

  async request(accountId: string, request: GoogleRequest): Promise<GoogleResponse> {
    this.log.push(`${request.method} ${request.path}`);
    return this.handle(accountId, request);
  }

  handle(accountId: string, request: GoogleRequest): GoogleResponse {
    const account = this.#accounts.get(accountId);
    if (!account) return { status: 401, data: { error: { message: "No such account." } } };
    const path = request.path;
    if (request.method === "GET" && path === "/calendar/v3/users/me/calendarList")
      return { status: 200, data: { items: account.calendars } };
    const match = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/u.exec(path);
    if (!match?.[1]) return { status: 404, data: { error: { message: `No route ${path}.` } } };
    const calendarId = decodeURIComponent(match[1]);
    const eventId = match[2] ? decodeURIComponent(match[2]) : undefined;
    const calendar = account.calendars.find((entry) => entry.id === calendarId);
    if (!calendar) return { status: 404, data: { error: { message: "Not Found" } } };
    const list = this.#list(accountId, calendarId);
    const query = request.query ?? {};
    const writable = calendar.accessRole === "owner" || calendar.accessRole === "writer";
    if (request.method === "GET" && !eventId) {
      const from = query.timeMin ? Date.parse(query.timeMin) : Number.NEGATIVE_INFINITY;
      const to = query.timeMax ? Date.parse(query.timeMax) : Number.POSITIVE_INFINITY;
      const inRange = list.filter((event) => {
        const start = instant(event.start, false);
        const end = instant(event.end, true);
        return start < to && end > from && event.status !== "cancelled";
      });
      const offset = query.pageToken ? Number(query.pageToken) : 0;
      const page = inRange.slice(offset, offset + this.pageSize);
      const next = offset + this.pageSize < inRange.length ? String(offset + this.pageSize) : undefined;
      return { status: 200, data: { items: page, ...(next ? { nextPageToken: next } : {}) } };
    }
    if (!writable) return { status: 403, data: { error: { message: "Forbidden" } } };
    if (request.method === "POST" && !eventId) {
      const body = isDynamicRecord(request.body) ? request.body : {};
      return { status: 200, data: this.#withMeet(list, this.put(accountId, calendarId, body), body, query) };
    }
    const index = list.findIndex((event) => event.id === eventId);
    if (index < 0) return { status: 404, data: { error: { message: "Not Found" } } };
    if (request.method === "PATCH" || request.method === "PUT") {
      const body = isDynamicRecord(request.body) ? request.body : {};
      const current = list[index];
      if (!current) return { status: 404, data: { error: { message: "Not Found" } } };
      const next: FakeGoogleEvent = {
        ...(request.method === "PATCH" ? current : { id: current.id }),
        ...body,
        id: current.id,
        updated: new Date().toISOString(),
      };
      list[index] = next;
      return { status: 200, data: this.#withMeet(list, next, body, query) };
    }
    if (request.method === "DELETE") {
      list.splice(index, 1);
      return { status: 204, data: null };
    }
    return { status: 405, data: { error: { message: "Method not allowed" } } };
  }

  /** A Meet room for an event that asked for one (`conferenceDataVersion=1` and a create request). */
  #withMeet(
    list: FakeGoogleEvent[],
    event: FakeGoogleEvent,
    body: DynamicRecord,
    query: Readonly<Record<string, string>>,
  ): FakeGoogleEvent {
    const create =
      isDynamicRecord(body.conferenceData) && isDynamicRecord(body.conferenceData.createRequest)
        ? body.conferenceData
        : null;
    if (!create || query.conferenceDataVersion !== "1") return event;
    const code =
      `${randomBytes(2).toString("hex")}-${randomBytes(2).toString("hex")}-${randomBytes(2).toString("hex")}`.slice(
        0,
        12,
      );
    const link = `https://meet.google.com/${code}`;
    const withRoom: FakeGoogleEvent = {
      ...event,
      hangoutLink: link,
      conferenceData: {
        conferenceId: code,
        conferenceSolution: { key: { type: "hangoutsMeet" }, name: "Google Meet" },
        entryPoints: [{ entryPointType: "video", uri: link }],
      },
    };
    const index = list.findIndex((entry) => entry.id === event.id);
    if (index >= 0) list[index] = withRoom;
    return withRoom;
  }
}

function instant(value: unknown, end: boolean): number {
  if (!isDynamicRecord(value)) return Number.NaN;
  if (isString(value.dateTime)) return Date.parse(value.dateTime);
  if (isString(value.date)) return Date.parse(`${value.date}T00:00:00Z`) + (end ? 0 : 0);
  return Number.NaN;
}
