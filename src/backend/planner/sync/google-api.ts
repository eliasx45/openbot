/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): how the Google Calendar sync reaches Google. The
 * adapter speaks the plain Calendar API v3 (`/calendar/v3/...`); a transport adds the account's sign-in.
 * - `ComposioGoogleCalendar` (in `fork-composio.ts`): Composio's proxy, with the Google accounts connected in
 *   Composio (the same Composio user as Ghostpoint). OpenBot never holds a Google token.
 * - `HttpGoogleCalendar`: a base URL, for the mock Google server of the tests (env
 *   `OPENBOT_FORK_GOOGLE_CALENDAR_MOCK=http://127.0.0.1:<port>`).
 */

import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export interface GoogleAccount {
  id: string;
  label: string;
}

type GoogleJson = string | number | boolean | null | undefined | GoogleJson[] | { [key: string]: GoogleJson };
export type GoogleBody = { [key: string]: GoogleJson };

export interface GoogleRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** `/calendar/v3/...` */
  path: string;
  query?: Record<string, string>;
  body?: GoogleBody;
}

export interface GoogleResponse {
  status: number;
  data: unknown;
}

export interface GoogleCalendarApi {
  available(): { available: boolean; reason?: string };
  accounts(): Promise<GoogleAccount[]>;
  request(accountId: string, request: GoogleRequest): Promise<GoogleResponse>;
  /** A sign-in page for one more Google account (null when this transport cannot add one). */
  connect(): Promise<{ url: string | null; error?: string }>;
}

export class GoogleApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** The answer's JSON object (empty for no body). Throws for any answer that is not 2xx. */
export async function googleCall(
  api: GoogleCalendarApi,
  accountId: string,
  request: GoogleRequest,
): Promise<DynamicRecord> {
  const response = await api.request(accountId, request);
  if (response.status < 200 || response.status >= 300) {
    const detail =
      isDynamicRecord(response.data) && isDynamicRecord(response.data.error) && isString(response.data.error.message)
        ? response.data.error.message
        : `HTTP ${response.status}`;
    throw new GoogleApiError(response.status, `Google Calendar: ${detail}`);
  }
  return isDynamicRecord(response.data) ? response.data : {};
}

export class HttpGoogleCalendar implements GoogleCalendarApi {
  readonly #base: string;

  constructor(base: string) {
    this.#base = base.replace(/\/$/u, "");
  }

  available() {
    return { available: true };
  }

  async accounts(): Promise<GoogleAccount[]> {
    const response = await fetch(`${this.#base}/_accounts`, { signal: AbortSignal.timeout(10_000) });
    const data = await response.json();
    return Array.isArray(data)
      ? data.flatMap((entry) =>
          isDynamicRecord(entry) && isString(entry.id) && isString(entry.label)
            ? [{ id: entry.id, label: entry.label }]
            : [],
        )
      : [];
  }

  async request(accountId: string, request: GoogleRequest): Promise<GoogleResponse> {
    const url = new URL(`${this.#base}${request.path}`);
    for (const [name, value] of Object.entries(request.query ?? {})) url.searchParams.set(name, value);
    const response = await fetch(url, {
      method: request.method,
      headers: {
        "x-openbot-account": accountId,
        ...(request.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data };
  }

  async connect() {
    return { url: `${this.#base}/_connect` };
  }
}
