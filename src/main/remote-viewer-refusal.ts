import type { IncomingMessage, ServerResponse } from "node:http";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";

const VIEWER_PAGE_PATH = new RegExp(
  `^${TEAM_API_ROUTES.remoteScreen.sessions}/([A-Za-z0-9-]+)/(?:viewer|moonlight/stream\\.html)(?:\\?|$)`,
  "u",
);

export function refuseViewerRequest(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  status: number,
  text: string,
): void {
  const sessionId = request.method === "GET" ? VIEWER_PAGE_PATH.exec(path)?.[1] : undefined;
  if (sessionId === undefined) {
    response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end(text);
    return;
  }
  const refusal = JSON.stringify({ source: "openbot-moonlight", type: "viewer-state", sessionId, state: "error" });
  response.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(
    `<!doctype html><meta charset="utf-8"><title>OpenBot Moonlight Remote</title><meta name="color-scheme" content="dark"><style>html{background:#090b0c}</style><script>addEventListener("load",()=>parent.postMessage(${refusal},"*"))</script>`,
  );
}
