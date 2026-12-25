import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer, type Server, type TLSSocket } from "node:tls";
import {
  type EmailErrorCode,
  type EmailSendInput,
  type EmailSendResult,
  isEmailSendResult,
  type TeamMemberSummary,
} from "@openbot/contracts/ipc";
import { TEAM_CURRENT_CAPABILITIES, teamCapabilityHeaders } from "@openbot/contracts/team-protocol/current";
import { EMAIL_ROUTES, EMAIL_SEND_REFUSALS_CAPABILITY } from "@openbot/contracts/team-protocol/email-v1";
import { TEAM_PROTOCOL_VERSION_HEADER } from "@openbot/contracts/team-protocol/v1";
import { TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import { Effect, Result } from "effect";
import type { StoredEmailAccount } from "../src/main/email/email-account-store";
import { composeMessage, noTemplatePictures, SmtpPool } from "../src/main/email/email-send";
import { createEmailService } from "../src/main/email/email-service";
import { requestCapabilities, requestProtocol } from "../src/main/team-api/request-helpers";
import { routeEmail } from "../src/main/team-api/route-email";

const OUT = resolve(import.meta.dirname, "../.openbot-build/email-send-refusals-e2e");
const FROM = "anna@northwind.test";
const TO = "jonas@fieldnotes.test";

type Refusal =
  | { at: "MAIL FROM" | "RCPT TO" | "DATA" | "MESSAGE"; reply: string }
  | { at: "MAIL FROM" | "MESSAGE"; drop: true }
  | null;

interface SmtpCase {
  name: string;
  to?: string;
  refusal: Refusal;
  expected: EmailErrorCode | "sent";
}

interface Step {
  name: string;
  passed: boolean;
  detail: string;
}

const SMTP_CASES: readonly SmtpCase[] = [
  {
    name: "553 at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: "553 5.7.1 Sender address rejected" },
    expected: "sender-refused",
  },
  {
    name: "550 at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 5.1.1 User unknown" },
    expected: "recipient-refused",
  },
  {
    name: "550 5.4.5 sending limit at MAIL FROM",
    refusal: {
      at: "MAIL FROM",
      reply: "550-5.4.5 Daily user sending limit exceeded.\r\n550 5.4.5 Ask your provider for details",
    },
    expected: "message-refused",
  },
  {
    name: "554 5.7.1 relay refusal of a named recipient",
    refusal: { at: "RCPT TO", reply: `554 5.7.1 <${TO}>: Relay access denied` },
    expected: "recipient-refused",
  },
  {
    name: "550 with no status code at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 No such user here" },
    expected: "recipient-refused",
  },
  {
    name: "550 5.7.1 of a recipient that names a sender rule",
    refusal: { at: "RCPT TO", reply: `550 5.7.1 <${TO}>: Recipient address rejected: sender not allowed` },
    expected: "recipient-refused",
  },
  {
    name: "553 5.7.1 sender not owned, reported at RCPT TO",
    refusal: {
      at: "RCPT TO",
      reply: `553 5.7.1 <${FROM.toUpperCase()}>: Sender address rejected: not owned by user anna`,
    },
    expected: "sender-refused",
  },
  {
    name: "550 5.1.8 sender domain, reported at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 5.1.8 Domain not found" },
    expected: "sender-refused",
  },
  {
    name: "550 5.1.0 unknown sender, reported at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550 5.1.0 <${FROM}>: Sender address rejected: User unknown` },
    expected: "sender-refused",
  },
  {
    name: "550 sender verification with no status code, reported at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550-Verification failed for <${FROM}>\r\n550 Sender verify failed` },
    expected: "sender-refused",
  },
  {
    name: "554 5.7.1 blocked client, reported at RCPT TO",
    refusal: {
      at: "RCPT TO",
      reply: "554 5.7.1 Service unavailable; Client host [192.0.2.7] blocked using bl.example.test",
    },
    expected: "message-refused",
  },
  {
    name: "550 5.7.1 policy with no address at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 5.7.1 Access denied" },
    expected: "message-refused",
  },
  {
    name: "550 blocked client at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: "550 192.0.2.7 is in a blocklist" },
    expected: "message-refused",
  },
  {
    name: "a named recipient with an apostrophe",
    to: "sean.o'brien@fieldnotes.test",
    refusal: { at: "RCPT TO", reply: "554 5.7.1 <sean.o'brien@fieldnotes.test>: Relay access denied" },
    expected: "recipient-refused",
  },
  {
    name: "a named recipient in quotes before a full stop",
    to: "jonas@fieldnotes.test",
    refusal: { at: "RCPT TO", reply: "550 5.7.1 No sender access to 'jonas@fieldnotes.test'." },
    expected: "recipient-refused",
  },
  {
    name: "a named recipient after an equals sign",
    to: "jonas@fieldnotes.test",
    refusal: { at: "RCPT TO", reply: "550 5.7.1 Access denied, to=jonas@fieldnotes.test." },
    expected: "recipient-refused",
  },
  {
    name: "a recipient that contains the From address",
    to: "news.anna@northwind.test",
    refusal: { at: "RCPT TO", reply: "554 5.7.1 <news.anna@northwind.test>: Relay access denied" },
    expected: "recipient-refused",
  },
  {
    name: "a recipient with an international domain",
    to: "jonas@bücher.test",
    refusal: { at: "RCPT TO", reply: "554 5.7.1 <jonas@xn--bcher-kva.test>: Relay access denied" },
    expected: "recipient-refused",
  },
  {
    name: "sending limit that names the sender, at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: `550 User ${FROM} has exceeded its 24-hour sending limit.` },
    expected: "message-refused",
  },
  {
    name: "sending limit that names the sender, at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550 User ${FROM} has exceeded its 24-hour sending limit.` },
    expected: "message-refused",
  },
  {
    name: "rate limit with no status code at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: "550 Rate limit exceeded: 400 messages per hour" },
    expected: "busy",
  },
  {
    name: "rate limit with no status code at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Rate limit exceeded: 400 messages per hour" },
    expected: "busy",
  },
  {
    name: "relay limit at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 SMTP relay quota exceeded" },
    expected: "message-refused",
  },
  {
    name: "message size at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: "552 Message size exceeds fixed maximum message size" },
    expected: "message-refused",
  },
  {
    name: "unclear refusal at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: "550 Access denied" },
    expected: "message-refused",
  },
  {
    name: "unclear refusal at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Administrative prohibition" },
    expected: "message-refused",
  },
  {
    name: "suspended account that names the sender, at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: `550 Outgoing mail from ${FROM} has been suspended` },
    expected: "message-refused",
  },
  {
    name: "suspended account at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Your mailbox is suspended" },
    expected: "message-refused",
  },
  {
    name: "no permission to send as the sender, at MAIL FROM",
    refusal: { at: "MAIL FROM", reply: "550 5.7.60 SMTP; Client does not have permissions to send as this sender" },
    expected: "sender-refused",
  },
  {
    name: "unlisted sender with a recipient table, at RCPT TO",
    refusal: {
      at: "RCPT TO",
      reply: `550 5.1.0 <${FROM}>: Sender address rejected: User unknown in local recipient table`,
    },
    expected: "sender-refused",
  },
  {
    name: "blocked HELO at RCPT TO",
    refusal: { at: "RCPT TO", reply: "504 5.5.2 <laptop>: Helo command rejected: need fully-qualified hostname" },
    expected: "message-refused",
  },
  {
    name: "relay refusal with no address at RCPT TO",
    refusal: { at: "RCPT TO", reply: "554 5.7.1 Relay access denied" },
    expected: "recipient-refused",
  },
  {
    name: "mailbox unavailable at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Requested action not taken: mailbox unavailable" },
    expected: "recipient-refused",
  },
  {
    name: "full mailbox at RCPT TO",
    refusal: { at: "RCPT TO", reply: "552 5.2.2 Mailbox over quota" },
    expected: "recipient-refused",
  },
  {
    name: "5.1.0 that names only the From address, at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550 5.1.0 <${FROM}>: Address rejected` },
    expected: "sender-refused",
  },
  {
    name: "unknown user that is the From address, at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550 <${FROM}>: User unknown` },
    expected: "sender-refused",
  },
  {
    name: "own account that cannot send from the address, at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 5.7.1 Your account is not allowed to send from this address" },
    expected: "sender-refused",
  },
  {
    name: "own message to an unknown user, at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 5.1.1 Your message could not be delivered: user unknown" },
    expected: "recipient-refused",
  },
  {
    name: "own suspended mailbox that is named, at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550 Your mailbox <${FROM}> is suspended` },
    expected: "message-refused",
  },
  {
    name: "disabled mailbox that is the From address, at RCPT TO",
    refusal: { at: "RCPT TO", reply: `550 Mailbox ${FROM} is disabled` },
    expected: "message-refused",
  },
  {
    name: "disabled recipient mailbox at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Recipient mailbox is disabled" },
    expected: "recipient-refused",
  },
  {
    name: "disabled relay at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Relaying disabled" },
    expected: "recipient-refused",
  },
  {
    name: "suspended sender mailbox at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 Sender mailbox is suspended" },
    expected: "message-refused",
  },
  {
    name: "unknown sender with an address status and no address, at RCPT TO",
    refusal: { at: "RCPT TO", reply: "550 5.1.1 Sender address unknown" },
    expected: "message-refused",
  },
  { name: "554 at DATA", refusal: { at: "DATA", reply: "554 5.7.1 Transaction failed" }, expected: "message-refused" },
  {
    name: "554 after the message data",
    refusal: { at: "MESSAGE", reply: "554 5.7.1 Message rejected as spam" },
    expected: "message-refused",
  },
  { name: "451 at RCPT TO", refusal: { at: "RCPT TO", reply: "451 4.7.1 Greylisted" }, expected: "busy" },
  {
    name: "452 after the message data",
    refusal: { at: "MESSAGE", reply: "452 4.3.1 Insufficient storage" },
    expected: "busy",
  },
  {
    name: "530 sign-in refusal stays a sign-in error",
    refusal: { at: "MAIL FROM", reply: "530 5.7.0 Authentication required" },
    expected: "auth",
  },
  { name: "connection lost before the message data", refusal: { at: "MAIL FROM", drop: true }, expected: "network" },
  { name: "connection lost after the message data", refusal: { at: "MESSAGE", drop: true }, expected: "maybe-sent" },
  { name: "accepted", refusal: null, expected: "sent" },
];

function selfSignedCertificate(directory: string): { key: Buffer; cert: Buffer } {
  const keyPath = join(directory, "key.pem");
  const certPath = join(directory, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

function startSmtpServer(credentials: { key: Buffer; cert: Buffer }, refusal: Refusal): Promise<Server> {
  const server = createServer(credentials, (socket: TLSSocket) => {
    let buffer = "";
    let inData = false;
    const answer = (step: "MAIL FROM" | "RCPT TO" | "DATA" | "MESSAGE", accepted: string) => {
      if (refusal?.at !== step) return socket.write(`${accepted}\r\n`);
      if ("drop" in refusal) return socket.destroy();
      return socket.write(`${refusal.reply}\r\n`);
    };
    socket.write("220 127.0.0.1 ESMTP\r\n");
    socket.on("error", () => undefined);
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line !== ".") continue;
          inData = false;
          answer("MESSAGE", "250 2.0.0 queued");
          continue;
        }
        const command = line.toUpperCase();
        if (command.startsWith("EHLO")) socket.write("250-127.0.0.1\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        else if (command.startsWith("AUTH")) socket.write("235 2.7.0 accepted\r\n");
        else if (command.startsWith("MAIL FROM")) answer("MAIL FROM", "250 2.1.0 ok");
        else if (command.startsWith("RCPT TO")) answer("RCPT TO", "250 2.1.5 ok");
        else if (command === "DATA" && refusal?.at === "DATA") answer("DATA", "354 go");
        else if (command === "DATA") {
          inData = true;
          socket.write("354 go\r\n");
        } else if (command === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

function portOf(server: Server | HttpServer): number {
  const address = server.address();
  assert(address && typeof address === "object");
  return address.port;
}

function account(port: number): StoredEmailAccount {
  const server = { host: "127.0.0.1", port, security: "tls" as const };
  return {
    id: `send-refusals-e2e-${port}`,
    address: FROM,
    name: "Anna Kowalska",
    hue: 210,
    username: FROM,
    imap: server,
    smtp: server,
    providerId: null,
    savesSent: true,
    aliases: [],
    aliasesFound: true,
    catchAll: false,
  };
}

async function sendThroughPool(
  credentials: { key: Buffer; cert: Buffer },
  refusal: Refusal,
  to: string,
): Promise<EmailSendResult> {
  const server = await startSmtpServer(credentials, refusal);
  const pool = new SmtpPool();
  try {
    const stored = account(portOf(server));
    const message = await Effect.runPromise(
      composeMessage(
        stored,
        { from: FROM, to: [to], cc: [], subject: "Report", text: "Hi Jonas" },
        null,
        [],
        noTemplatePictures,
      ),
    );
    const sent = await Effect.runPromise(Effect.result(pool.send({ account: stored, password: "secret" }, message)));
    return Result.isSuccess(sent) ? { ok: true } : { ok: false, error: sent.failure.code };
  } finally {
    await Effect.runPromise(pool.closeAll());
    await new Promise((done) => server.close(done));
  }
}

const MEMBER: TeamMemberSummary = {
  id: "member-ada",
  username: "ada",
  email: "ada@example.com",
  name: "Ada",
  role: "owner",
  createdAt: "2026-12-17T00:00:00.000Z",
  disabled: false,
};

function startTeamApi(directory: string, sendResult: () => EmailSendResult): Promise<HttpServer> {
  const service = createEmailService({
    directory,
    cipher: {
      canPersist: () => true,
      encrypt: (value: string) => Buffer.from(value, "utf8"),
      decrypt: (value: Buffer) => value.toString("utf8"),
    },
    onChanged: () => undefined,
    onTemplatesChanged: () => undefined,
    onSyncChanged: () => undefined,
    generateText: () => Effect.succeed(""),
    drafts: { read: () => Effect.succeed(null), discard: () => Effect.void },
  });
  const email = { ...service, send: (_input: EmailSendInput) => Effect.succeed(sendResult()) };
  const server = createHttpServer((request, response) => {
    const json = (status: number, value: object | null) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
      return "handled" as const;
    };
    routeEmail(
      {
        request,
        response,
        method: request.method ?? "GET",
        url: new URL(request.url ?? "/", "http://127.0.0.1"),
        protocol: requestProtocol(request),
        capabilities: requestCapabilities(request),
        member: MEMBER,
        token: "token",
        sessionId: "session",
        sessionExpiresAt: "2027-01-01T00:00:00.000Z",
        fromChrome: false,
        sentMessage: () => undefined,
        channelLevel: () => "chat",
        threadChannelLevel: () => "none",
        agentLevel: () => "manage",
        json,
        empty: (status) => json(status, null),
      },
      email,
    ).catch((error: unknown) => json(500, { error: error instanceof Error ? error.message : "failed" }));
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

async function postSend(port: number, capabilities: readonly string[]): Promise<EmailErrorCode | "sent"> {
  const response = await fetch(`http://127.0.0.1:${port}${EMAIL_ROUTES.send}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [TEAM_PROTOCOL_VERSION_HEADER]: String(TEAM_PROTOCOL_V10),
      ...teamCapabilityHeaders(TEAM_PROTOCOL_V10, capabilities),
    },
    body: JSON.stringify({
      accountId: "e2e",
      from: FROM,
      to: [TO],
      cc: [],
      subject: "Report",
      text: "Hi",
      replyTo: null,
    }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert(isEmailSendResult(result));
  return result.ok ? "sent" : result.error;
}

async function main(): Promise<void> {
  const steps: Step[] = [];
  const record = (name: string, passed: boolean, detail: string) => steps.push({ name, passed, detail });
  const directory = await mkdtemp(join(tmpdir(), "openbot-email-send-refusals-"));
  try {
    const credentials = selfSignedCertificate(directory);
    for (const smtpCase of SMTP_CASES) {
      const result = await sendThroughPool(credentials, smtpCase.refusal, smtpCase.to ?? TO);
      const outcome = result.ok ? "sent" : result.error;
      record(`SMTP ${smtpCase.name} gives ${smtpCase.expected}`, outcome === smtpCase.expected, outcome);
    }
    const earlierClient = TEAM_CURRENT_CAPABILITIES.filter(
      (capability) => capability !== EMAIL_SEND_REFUSALS_CAPABILITY,
    );
    const fallbacks: readonly [EmailErrorCode, EmailErrorCode][] = [
      ["sender-refused", "server"],
      ["recipient-refused", "server"],
      ["message-refused", "server"],
      ["busy", "server"],
      ["maybe-sent", "timeout"],
      ["auth", "auth"],
    ];
    let hostResult: EmailSendResult = { ok: true };
    const api = await startTeamApi(join(directory, "email"), () => hostResult);
    try {
      const port = portOf(api);
      for (const [code, earlier] of fallbacks) {
        hostResult = { ok: false, error: code };
        const current = await postSend(port, TEAM_CURRENT_CAPABILITIES);
        const older = await postSend(port, earlierClient);
        record(`Team API send gives ${code} to a current client`, current === code, current);
        record(
          `Team API send gives ${earlier} for ${code} to a client without the capability`,
          older === earlier,
          older,
        );
      }
    } finally {
      await new Promise((done) => api.close(done));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  mkdirSync(OUT, { recursive: true });
  const report = { passed: steps.every((step) => step.passed), steps };
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const step of steps) process.stdout.write(`${step.passed ? "PASS" : "FAIL"} ${step.name} (${step.detail})\n`);
  process.stdout.write(`report: ${join(OUT, "report.json")}\n`);
  if (!report.passed) process.exitCode = 1;
}

await main();
