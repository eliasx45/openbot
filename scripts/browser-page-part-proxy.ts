import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { connect, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { BrowserWindow, webContents } from "electron";
import { BrowserHost } from "../src/backend/browser-host";
import { RelayAddressRefused, type RelayExit } from "../src/backend/browser-profiles/browser-proxy-relay";
import type { BrowserProxyConnection } from "../src/backend/browser-profiles/browser-proxy-store";
import { runCauseEffect } from "../src/backend/effect-boundary";

const NOTE_START = "A part of this page";
const OFFLINE_MEMBER = "offline-member";
const REFUSED_USER = "refused-user";
const SNAPSHOT_ERRORS_WITH_NOTE = 19;
const ERRORS_TIMEOUT_MS = 10_000;

interface ProxyCase {
  name: string;
  proxy: BrowserProxyConnection | { kind: "system"; port: number };
  parts: string[];
  note: string | null;
}

export async function runPagePartProxyScenario(root: string): Promise<void> {
  const page = createHttpServer((request, response) => {
    const parts = new URL(request.url ?? "/", "http://127.0.0.1").searchParams.getAll("part");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      `<!doctype html><title>Sign in</title><main>Processing your request...</main>${parts.map((part) => `<script src="${part}"></script>`).join("")}`,
    );
  });
  const refusingProxy = answeringServer("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  const socksProxy = createServer(answerSocks);
  const site = createServer((socket) => socket.on("error", () => socket.destroy()).end());
  const stopped = createServer();
  const servers = [page, refusingProxy, socksProxy, site];
  const [pagePort, refusingPort, socksPort, sitePort, stoppedPort] = await Promise.all(
    [...servers, stopped].map(listen),
  );
  assert(pagePort && refusingPort && socksPort && sitePort && stoppedPort);
  await close(stopped);

  const address = (
    port: number,
    username: string | null = null,
    scheme: "http" | "socks5" = "http",
  ): BrowserProxyConnection => ({
    kind: "address",
    proxyId: `proxy-${port}`,
    scheme,
    host: "127.0.0.1",
    port,
    username,
    password: username === null ? null : "password",
  });
  const computer = (memberId: string): BrowserProxyConnection => ({ kind: "computer", proxyId: memberId, memberId });
  const parts = (count: number, host = "part.example") =>
    Array.from({ length: count }, (_, index) => `https://${host}/${index}.js`);
  const cases: ProxyCase[] = [
    {
      name: "system-stopped",
      proxy: { kind: "system", port: stoppedPort },
      parts: parts(3),
      note: "settings of the computer",
    },
    {
      name: "system-stopped-many-parts",
      proxy: { kind: "system", port: stoppedPort },
      parts: parts(45),
      note: "settings of the computer",
    },
    { name: "system-refuses-address", proxy: { kind: "system", port: refusingPort }, parts: parts(3), note: null },
    { name: "profile-stopped", proxy: address(stoppedPort), parts: parts(3), note: "the proxy 127.0.0.1" },
    { name: "profile-refuses-address", proxy: address(refusingPort), parts: parts(3), note: null },
    { name: "socks-stopped", proxy: address(stoppedPort, null, "socks5"), parts: parts(3), note: "does not answer" },
    { name: "socks-refuses-address", proxy: address(socksPort, null, "socks5"), parts: parts(3), note: null },
    {
      name: "socks-with-sign-in-stopped",
      proxy: address(stoppedPort, "user", "socks5"),
      parts: parts(3),
      note: "does not answer",
    },
    {
      name: "socks-with-sign-in-refuses-address",
      proxy: address(socksPort, "user", "socks5"),
      parts: parts(3),
      note: null,
    },
    {
      name: "socks-refuses-sign-in",
      proxy: address(socksPort, REFUSED_USER, "socks5"),
      parts: parts(3),
      note: null,
    },
    { name: "computer-offline", proxy: computer(OFFLINE_MEMBER), parts: parts(3), note: "is offline" },
    {
      name: "computer-refuses-local-address",
      proxy: computer("online-member"),
      parts: Array.from({ length: 3 }, (_, index) => [
        `https://10.0.0.${index + 1}/part.js`,
        `https://works-${index}.example/part.js`,
      ]).flat(),
      note: null,
    },
  ];
  const proxies = new Map(cases.map((entry) => [entry.name, entry.proxy]));
  const profileProxy = (profileId: string) => {
    const proxy = proxies.get(profileId);
    return proxy === undefined || proxy.kind === "system" ? null : proxy;
  };
  const computerExit =
    (memberId: string): RelayExit =>
    async (target) => {
      if (memberId === OFFLINE_MEMBER) throw new Error("closed");
      if (target.host.startsWith("10.")) throw new RelayAddressRefused();
      return { stream: await connected(sitePort), early: Buffer.alloc(0) };
    };

  const window = new BrowserWindow({ show: false });
  const browser = new BrowserHost(window, join(root, "downloads"), join(root, "page-part-proxy-tabs.json"), {
    browserProfile: (agentId) =>
      proxies.get(agentId)?.kind === "system" ? { kind: "agent" } : { kind: "profile", profileId: agentId },
    profileExists: () => true,
    profileProxy,
    computerExit,
    computerOnline: (memberId) => memberId !== OFFLINE_MEMBER,
  });
  const pageUrl = (urls: string[]) =>
    `http://127.0.0.1:${pagePort}/?${urls.map((url) => `part=${encodeURIComponent(url)}`).join("&")}`;
  const contentsAt = (url: string) => {
    const contents = webContents.getAllWebContents().find((entry) => !entry.isDestroyed() && entry.getURL() === url);
    assert(contents, `No page is open at ${url}`);
    return contents;
  };
  const errorsRecorded = async (tabId: string, count: number) => {
    const deadline = Date.now() + ERRORS_TIMEOUT_MS;
    const recorded = () => browser.listTabs().find((tab) => tab.id === tabId)?.diagnosticErrorCount ?? 0;
    while (recorded() < count && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  };
  const read = async (tabId: string) => {
    const messages = (await runCauseEffect(browser.snapshot(tabId))).diagnostics.map((entry) => entry.message);
    const notes = messages.filter((message) => message.startsWith(NOTE_START));
    return { notes, errors: messages.length - notes.length, messages };
  };
  const report: Record<string, { notes: string[]; errors: number }> = {};
  try {
    for (const { name, proxy, parts: urls, note } of cases) {
      const start = pageUrl([]) + name;
      const tab = await runCauseEffect(browser.open(start, name, name));
      if (proxy.kind === "system")
        await contentsAt(start).session.setProxy({
          mode: "fixed_servers",
          proxyRules: `http://127.0.0.1:${proxy.port}`,
        });
      await runCauseEffect(browser.loadUrl(tab.id, pageUrl(urls)));
      const expectedErrors = Math.min(urls.length, SNAPSHOT_ERRORS_WITH_NOTE);
      await errorsRecorded(
        tab.id,
        urls.length + (note === null ? 0 : Math.ceil(urls.length / SNAPSHOT_ERRORS_WITH_NOTE)),
      );
      const { notes, errors, messages } = await read(tab.id);
      report[name] = { notes, errors };
      assert.equal(errors, expectedErrors, `${name}: ${JSON.stringify(messages)}`);
      assert.equal(notes.length, note === null ? 0 : 1, `${name}: ${JSON.stringify(messages)}`);
      if (note !== null) assert(notes[0]?.includes(note), `${name}: ${notes[0]}`);
      if (name.endsWith("refuses-address"))
        assert(
          messages.every((message) => /ERR_(?:TUNNEL|SOCKS)_CONNECTION_FAILED/u.test(message)),
          `${name}: ${JSON.stringify(messages)}`,
        );
      if (name === "system-stopped") {
        await runCauseEffect(browser.beginTakeover(tab.id));
        browser.endTakeover(tab.id, true);
        await contentsAt(pageUrl(urls)).executeJavaScript(
          `new Promise((resolve) => { const part = document.createElement("script"); part.onerror = () => resolve(true); part.src = "https://part.example/late.js"; document.body.append(part); })`,
        );
        await errorsRecorded(tab.id, 2);
        const after = await read(tab.id);
        report[`${name}-after-takeover`] = { notes: after.notes, errors: after.errors };
        assert.equal(after.notes.length, 1, `after a takeover: ${JSON.stringify(after.messages)}`);
      }
      await runCauseEffect(browser.close(tab.id));
    }
    process.stdout.write("BrowserHost: a failed page part names the proxy only when the proxy itself fails.\n");
  } finally {
    const reports = join(process.cwd(), ".openbot-build");
    await mkdir(reports, { recursive: true });
    await writeFile(join(reports, "browser-page-part-proxy.json"), `${JSON.stringify(report, null, 2)}\n`);
    await runCauseEffect(browser.destroy());
    window.destroy();
    const closed = Promise.all(servers.map(close));
    for (const socket of sockets) socket.destroy();
    await closed;
  }
}

const sockets = new Set<Socket>();

function answeringServer(answer: string): Server {
  return createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => socket.end(answer));
  });
}

function answerSocks(socket: Socket): void {
  let step: "greeting" | "sign-in" | "request" = "greeting";
  socket.on("error", () => socket.destroy());
  socket.on("data", (data) => {
    if (step === "greeting") {
      const withSignIn = data.subarray(2).includes(0x02);
      step = withSignIn ? "sign-in" : "request";
      socket.write(Buffer.from([0x05, withSignIn ? 0x02 : 0x00]));
    } else if (step === "sign-in") {
      step = "request";
      socket.write(Buffer.from([0x01, data.includes(REFUSED_USER) ? 0x01 : 0x00]));
    } else socket.end(Buffer.from([0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
  });
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("The server has no port."));
      else resolve(address.port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function connected(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("error", reject);
    socket.once("connect", () => resolve(socket));
  });
}
