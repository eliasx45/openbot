// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): a mock Google Calendar server for the end-to-end check.
// Serves `FakeGoogle` (src/backend/planner/sync/fake-google.ts) on 127.0.0.1 in the shape `HttpGoogleCalendar`
// calls: `GET /_accounts`, and the Calendar API v3 paths with the header `x-openbot-account`. No real Google
// account is ever reached.
import { createServer, type Server } from "node:http";
import { FakeGoogle } from "../../../src/backend/planner/sync/fake-google";
import type { GoogleRequest } from "../../../src/backend/planner/sync/google-api";

const METHODS: readonly GoogleRequest["method"][] = ["GET", "POST", "PATCH", "PUT", "DELETE"];

export interface GoogleMock {
  url: string;
  google: FakeGoogle;
  close(): Promise<void>;
}

export async function startGoogleMock(google = new FakeGoogle()): Promise<GoogleMock> {
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      void (async () => {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const send = (status: number, data: unknown) => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(data === null ? "" : JSON.stringify(data));
        };
        if (url.pathname === "/_accounts") return send(200, await google.accounts());
        const account = String(request.headers["x-openbot-account"] ?? "");
        const text = Buffer.concat(chunks).toString("utf8");
        const call: GoogleRequest = {
          method: METHODS.find((method) => method === request.method) ?? "GET",
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(text ? { body: JSON.parse(text) } : {}),
        };
        const answer = await google.request(account, call);
        send(answer.status, answer.data);
      })().catch((error: unknown) => {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: String(error) } }));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    google,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
