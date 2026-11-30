/**
 * Fork (docs/fork/FEATURES.md, "Composio"): Elias's apps (Gmail, Calendar, GitHub, Notion… about
 * 1,000 of them) for every agent, through one Composio Tool Router session. For Elias alone: one
 * Composio user for the whole app, the same one Ghostpoint uses (`ghostpoint-<mac user>`), so an
 * app he connected there works here too.
 *
 * The key is Keychain service `COMPOSIO_API_KEY` (as Ghostpoint): a project key (`ak_…`, header
 * `x-api-key`) or a user key (`uak_…`, header `x-user-api-key`). It is read with `security` at
 * start, kept in memory, registered for redaction, and never written to a file. The session (id and
 * MCP URL, no key) is kept beside the database and reused while Composio still knows it.
 *
 * The session is an MCP server row named "composio" in the MCP panel, listed with the Claude Code
 * servers (read-only, on/off switch). Agents get Composio's meta tools: COMPOSIO_SEARCH_TOOLS,
 * COMPOSIO_GET_TOOL_SCHEMAS, COMPOSIO_MULTI_EXECUTE_TOOL and COMPOSIO_MANAGE_CONNECTIONS (which
 * gives a connect link for an app that is not connected yet; the agent gives it to the user).
 *
 * Fork ("Planner calendar sync"): `googleCalendar()` gives the planner's Google Calendar sync its transport:
 * Composio's proxy (`tools/execute/proxy`) with each Google Calendar account connected in Composio, and a
 * connect link (`tool_router/session/<id>/link`) for one more. OpenBot never sees a Google token.
 */

import { execFile } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import type { McpServerConfig } from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import type { Logger } from "@openbot/logging";
import { toConfig } from "./fork-claude-code-mcp";
import { registerMcpSecretValues } from "./mcp-redaction";
import type { GoogleAccount, GoogleCalendarApi, GoogleRequest, GoogleResponse } from "./planner/sync/google-api";

const API = "https://backend.composio.dev/api/v3.1";
const FILE = "fork-composio.json";
const COMPOSIO_SERVER_NAME = "composio";

/** The line for the developer instructions, when the session is there. */
export const COMPOSIO_INSTRUCTIONS =
  "The user's apps (Gmail, Calendar, GitHub, Notion, Slack, Drive and about 1,000 more) are reachable through the composio MCP tools: find the right tool with COMPOSIO_SEARCH_TOOLS, read its arguments with COMPOSIO_GET_TOOL_SCHEMAS, then run it with COMPOSIO_MULTI_EXECUTE_TOOL. Use them before you tell the user you have no access to a service. When an app is not connected, COMPOSIO_MANAGE_CONNECTIONS gives its connect link: give the link to the user and wait. Ask before you send, post, delete or pay for the user unless they asked for it.";

type ComposioJson = string | number | boolean | null | undefined | ComposioJson[] | { [key: string]: ComposioJson };
type ComposioBody = { [key: string]: ComposioJson };
type ComposioCall = (method: string, path: string, body?: ComposioBody) => Promise<DynamicRecord>;

export class ForkComposio {
  readonly #file: string | null;
  readonly #logger: Pick<Logger, "warn" | "info">;
  #server: McpServerConfig | null = null;
  #onReady: (() => void) | null = null;
  #call: ComposioCall | null = null;
  #sessionId: string | null = null;

  constructor(options: { databasePath: string; logger: Pick<Logger, "warn" | "info"> }) {
    this.#file = options.databasePath.startsWith("/") ? join(dirname(options.databasePath), FILE) : null;
    this.#logger = options.logger;
  }

  /** The MCP row, once the session is ready. */
  servers(): McpServerConfig[] {
    return this.#server ? [this.#server] : [];
  }

  ready(): boolean {
    return this.#server !== null;
  }

  /** Reads the key and gets a session in the background; `onReady` runs when the row appears. */
  start(onReady: () => void): void {
    this.#onReady = onReady;
    void this.#connect();
  }

  async #connect(): Promise<void> {
    const key = await keychainKey();
    if (!key) {
      this.#logger.info("No Composio key in the Keychain (service COMPOSIO_API_KEY); Composio is off.");
      return;
    }
    const header = key.startsWith("uak_") ? "x-user-api-key" : "x-api-key";
    const call = async (method: string, path: string, body?: ComposioBody) => {
      const response = await fetch(`${API}/${path}`, {
        method,
        headers: { [header]: key, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) throw new Error(`Composio answered ${response.status} to ${method} ${path.split("/")[0]}`);
      const parsed = await response.json();
      if (!isDynamicRecord(parsed)) throw new Error(`Composio sent no object for ${method} ${path.split("/")[0]}`);
      return parsed;
    };
    try {
      let session = this.#saved();
      if (session) {
        // A session Composio no longer knows gets replaced.
        const found = await call("GET", `tool_router/session/${session.id}`).catch(() => null);
        if (!found) session = null;
      }
      if (!session) {
        const created = await call("POST", "tool_router/session", {
          user_id: composioUserId(),
          manage_connections: { enable: true },
          workbench: { enable: false },
          multi_account: { enable: true, require_explicit_selection: true },
        });
        const id = isString(created.session_id) ? created.session_id : null;
        const url = isDynamicRecord(created.mcp) && isString(created.mcp.url) ? created.mcp.url : null;
        if (!id || !url || !new URL(url).hostname.endsWith(".composio.dev"))
          throw new Error("Composio gave no session MCP URL.");
        session = { id, url };
        this.#save(session);
      }
      const config = toConfig(COMPOSIO_SERVER_NAME, { type: "http", url: session.url, headers: { [header]: key } });
      if (isString(config)) throw new Error(config);
      registerMcpSecretValues(config);
      this.#call = call;
      this.#sessionId = session.id;
      this.#server = config;
      this.#logger.info("Composio is ready.");
      this.#onReady?.();
    } catch (error) {
      this.#logger.warn("Composio did not start.", { reason: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Fork ("Planner calendar sync"): Google Calendar through Composio's proxy. */
  googleCalendar(): GoogleCalendarApi {
    return new ComposioGoogleCalendar(
      () => this.#call,
      () => this.#sessionId,
    );
  }

  #saved(): { id: string; url: string } | null {
    if (!this.#file) return null;
    try {
      const saved = JSON.parse(readFileSync(this.#file, "utf8"));
      return isDynamicRecord(saved) && isString(saved.id) && isString(saved.url)
        ? { id: saved.id, url: saved.url }
        : null;
    } catch {
      return null;
    }
  }

  #save(session: { id: string; url: string }): void {
    if (!this.#file) return;
    try {
      const temporary = `${this.#file}.tmp`;
      writeFileSync(temporary, JSON.stringify(session), { mode: 0o600 });
      renameSync(temporary, this.#file);
    } catch {}
  }
}

/** One Composio user for this Mac, shared with Ghostpoint. */
function composioUserId(): string {
  const name = userInfo()
    .username.toLowerCase()
    .replace(/[^a-z0-9_-]/gu, "");
  return `ghostpoint-${name || "mac"}`;
}

function keychainKey(): Promise<string | null> {
  return new Promise((resolve) => {
    if (process.platform !== "darwin") {
      resolve(process.env.COMPOSIO_API_KEY?.trim() || null);
      return;
    }
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-s", "COMPOSIO_API_KEY", "-w"],
      { timeout: 10_000 },
      (error, stdout) => resolve(error ? process.env.COMPOSIO_API_KEY?.trim() || null : stdout.trim() || null),
    );
  });
}

const GOOGLE_TOOLKIT = "googlecalendar";

function accountLabel(item: DynamicRecord): string {
  const state = isDynamicRecord(item.state) && isDynamicRecord(item.state.val) ? item.state.val : {};
  for (const value of [item.alias, state.email, state.displayName, state.account_id, item.word_id, item.id])
    if (isString(value) && value.trim() !== "") return value.trim().slice(0, 200);
  return "Google account";
}

class ComposioGoogleCalendar implements GoogleCalendarApi {
  readonly #call: () => ComposioCall | null;
  readonly #session: () => string | null;

  constructor(call: () => ComposioCall | null, session: () => string | null) {
    this.#call = call;
    this.#session = session;
  }

  available(): { available: boolean; reason?: string } {
    return this.#call()
      ? { available: true }
      : { available: false, reason: "Composio is not connected (Keychain service COMPOSIO_API_KEY)." };
  }

  #need(): ComposioCall {
    const call = this.#call();
    if (!call) throw new Error("Composio is not connected.");
    return call;
  }

  async accounts(): Promise<GoogleAccount[]> {
    const query = new URLSearchParams({
      toolkit_slugs: GOOGLE_TOOLKIT,
      statuses: "ACTIVE",
      user_ids: composioUserId(),
      limit: "50",
    });
    const data = await this.#need()("GET", `connected_accounts?${query.toString()}`);
    const items = Array.isArray(data.items) ? data.items : [];
    return items.flatMap((item) =>
      isDynamicRecord(item) && isString(item.id) && /^[A-Za-z0-9_.:-]{1,120}$/u.test(item.id)
        ? [{ id: item.id, label: accountLabel(item) }]
        : [],
    );
  }

  async request(accountId: string, request: GoogleRequest): Promise<GoogleResponse> {
    const data = await this.#need()("POST", "tools/execute/proxy", {
      endpoint: `https://www.googleapis.com${request.path}`,
      method: request.method,
      connected_account_id: accountId,
      user_id: composioUserId(),
      parameters: Object.entries(request.query ?? {}).map(([name, value]) => ({ name, value, type: "query" })),
      ...(request.body !== undefined && request.method !== "GET" && request.method !== "DELETE"
        ? { body: request.body }
        : {}),
    });
    return { status: typeof data.status === "number" ? data.status : 200, data: data.data ?? null };
  }

  async connect(): Promise<{ url: string | null; error?: string }> {
    const session = this.#session();
    if (!session) return { url: null, error: "Composio is not connected (Keychain service COMPOSIO_API_KEY)." };
    try {
      const data = await this.#need()("POST", `tool_router/session/${session}/link`, { toolkit: GOOGLE_TOOLKIT });
      const url = isString(data.redirect_url) ? data.redirect_url : null;
      return url && new URL(url).protocol === "https:"
        ? { url }
        : { url: null, error: "Composio gave no sign-in link." };
    } catch (error) {
      return { url: null, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
