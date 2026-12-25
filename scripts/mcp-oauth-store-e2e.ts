import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mcpAccountUrl } from "@openbot/contracts/mcp-accounts";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { z } from "zod";
import { runCauseEffect } from "../src/backend/effect-boundary";
import {
  McpOAuth,
  type McpOAuthRecord,
  mcpOAuthAccountKey,
  mcpOAuthRecordSchema,
  normalizeResource,
} from "../src/backend/mcp-oauth-provider";
import { McpOAuthStore } from "../src/main/mcp-oauth-store";
import type { SecretCipher } from "../src/main/provider-credential-store";
import { writeProviderReport } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/mcp-oauth-store-e2e");
const NOTION = "https://mcp.notion.com/mcp";
const VERCEL = "https://mcp.vercel.com/";
const STRIPE = "https://mcp.stripe.com/";
const REDIRECT_URL = "http://127.0.0.1:28417/mcp-auth";
const UNREADABLE = sourceText("error.mcp.signInFileUnreadable");

function cipher(key: string): SecretCipher {
  const marker = Buffer.from(`${key}:`);
  return {
    encrypt(plain) {
      return Buffer.concat([marker, Buffer.from(plain)]);
    },
    decrypt(bytes) {
      const expected = bytes.subarray(0, marker.length);
      if (!expected.equals(marker)) throw new Error("The test key does not match.");
      return bytes.subarray(marker.length).toString("utf8");
    },
  };
}

function tokens(id: string) {
  const grant = { token_type: "Bearer", refresh_token: `${id}-refresh`, access_token: `${id}-access` };
  return mcpOAuthRecordSchema.parse({ tokens: grant });
}

function registration(id: string) {
  const client = { redirect_uris: [REDIRECT_URL], client_id: `${id}-client` };
  return mcpOAuthRecordSchema.parse({ client });
}

function encryptRecord(key: string, value: McpOAuthRecord) {
  const encoded = cipher(key).encrypt(JSON.stringify(value));
  return encoded.toString("base64");
}

const envelopeSchema = z.object({
  version: z.literal(1),
  servers: z.record(z.string(), z.string()),
});

async function servers(path: string) {
  const serialized = await readFile(path, { encoding: "utf8" });
  const result = envelopeSchema.safeParse(JSON.parse(serialized));
  assert.ok(result.success, "The file must contain version 1 credentials.");
  return result.data.servers;
}

async function writeEnvelope(path: string, rows: Record<string, string>): Promise<void> {
  const envelope = envelopeSchema.parse({ version: 1, servers: rows });
  await writeFile(path, JSON.stringify(envelope), "utf8");
}

async function expectRows(path: string, expected: Record<string, string>) {
  assert.deepEqual(await servers(path), expected);
}

function expectLocked(store: McpOAuthStore, server: string) {
  assert.ok(store.read(server) === null, "The store returned a record it could not decrypt.");
}

async function expectUnreadable(operation: Effect.Effect<void, { readonly cause: unknown }>) {
  await assert.rejects(runCauseEffect(operation), (error) => error instanceof Error && error.message === UNREADABLE);
}

async function startAuthorizationServer() {
  const seen: string[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", base);
    const body = await readBody(request);
    seen.push(`${request.url ?? ""} ${body}`);
    answer(url.pathname, request, response, body);
  });
  function answer(path: string, request: IncomingMessage, response: ServerResponse, body: string) {
    if (path === "/.well-known/oauth-authorization-server")
      return json(response, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    if (path === "/.well-known/oauth-protected-resource/mcp")
      return json(response, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (path === "/register")
      return json(response, 201, {
        client_id: "registered",
        redirect_uris: [REDIRECT_URL],
        token_endpoint_auth_method: "none",
      });
    if (path === "/token" && request.method === "POST") {
      const code = new URLSearchParams(body).get("code") ?? "";
      return json(response, 200, {
        access_token: `access-${code}`,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: `refresh-${code}`,
      });
    }
    json(response, 404, {});
  }
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  return { base, seen, close: () => new Promise<void>((done) => server.close(() => done())) };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((done) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      text += chunk;
    });
    request.on("end", () => done(text));
  });
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
}

async function connect(
  store: McpOAuthStore,
  url: string,
  finish: "sign-in" | "cancel",
  code = "signed-in",
): Promise<void> {
  let state: string | null = null;
  const oauth = new McpOAuth({
    storage: store,
    openExternal: async (page) => {
      state = new URL(page).searchParams.get("state");
    },
    redirectUrl: REDIRECT_URL,
  });
  try {
    const signIn = oauth.signIn(url);
    assert.ok(signIn);
    assert.equal(await runCauseEffect(signIn.begin()), true);
    assert.ok(state);
    if (finish === "cancel") {
      assert.equal(oauth.cancelSignIn(url), true);
      await assert.rejects(runCauseEffect(signIn.complete()));
      return;
    }
    assert.equal(oauth.receiveAuthorizationCode(state, code), true);
    await runCauseEffect(signIn.complete());
  } finally {
    await runCauseEffect(oauth.close());
  }
}

const root = await mkdtemp(join(tmpdir(), "openbot-mcp-oauth-store-"));
const auth = await startAuthorizationServer();

try {
  const current = cipher("current");
  const reopen = async (path: string, unreadable = false) => {
    const store = new McpOAuthStore(path, current);
    const warning = await Effect.runPromise(store.load());
    if (unreadable) assert.equal(warning?.message, UNREADABLE);
    else assert.equal(warning, null);
    return store;
  };
  const old = (id: string) => encryptRecord("previous", tokens(id));
  const lockedPath = join(root, "locked.json");
  const lockedRows = { [NOTION]: old("notion"), [VERCEL]: old("vercel") };
  await writeEnvelope(lockedPath, lockedRows);
  const locked = await reopen(lockedPath, true);
  expectLocked(locked, NOTION);
  const app = registration("notion");
  async function registerNotion() {
    await runCauseEffect(locked.write(NOTION, app));
    assert.equal(locked.read(NOTION)?.client?.client_id, "notion-client");
    await expectRows(lockedPath, lockedRows);
  }
  await registerNotion();
  await runCauseEffect(locked.clear(NOTION));
  await expectRows(lockedPath, lockedRows);
  const registrationKeepsRows = { servers: Object.keys(lockedRows).sort(), ok: true };

  await registerNotion();
  const replacement = tokens("notion-new");
  await runCauseEffect(locked.write(NOTION, { ...app, ...replacement }));
  const recovered = await servers(lockedPath);
  assert.notEqual(recovered[NOTION], lockedRows[NOTION]);
  assert.equal(recovered[VERCEL], lockedRows[VERCEL]);
  const reread = await reopen(lockedPath);
  for (const storage of [locked, reread]) {
    expectLocked(storage, VERCEL);
    assert.deepEqual(storage.read(NOTION)?.tokens, replacement.tokens);
    assert.equal(storage.read(NOTION)?.client?.client_id, "notion-client");
  }
  const completedSignInKeepsOthers = { unread: [VERCEL], ok: true, readable: [NOTION] };

  const vercel = tokens("vercel-new");
  await runCauseEffect(reread.write(VERCEL, vercel));
  const both = await reopen(lockedPath);
  const grants = new Map([
    [NOTION, replacement],
    [VERCEL, vercel],
  ]);
  for (const [site, expected] of grants) assert.deepEqual(both.read(site)?.tokens, expected.tokens);
  const secondSignInRecoversRest = { readable: Array.from(grants.keys()).sort(), ok: true };

  const mixedPath = join(root, "mixed.json");
  const previous = old("stripe");
  const retained = tokens("notion");
  const rows = { [STRIPE]: previous, [NOTION]: encryptRecord("current", retained) };
  await writeEnvelope(mixedPath, rows);
  const mixed = await reopen(mixedPath);
  expectLocked(mixed, STRIPE);
  assert.deepEqual(mixed.read(NOTION)?.tokens, retained.tokens);
  await runCauseEffect(mixed.write(STRIPE, registration("stripe")));
  assert.equal((await servers(mixedPath))[STRIPE], previous);
  const stripe = tokens("stripe-new");
  await runCauseEffect(mixed.write(STRIPE, stripe));
  const restored = await reopen(mixedPath);
  assert.deepEqual(restored.read(STRIPE)?.tokens, stripe.tokens);
  assert.deepEqual(restored.read(NOTION)?.tokens, retained.tokens);
  const partialDecrypt = { kept: NOTION, recovered: STRIPE, ok: true };

  const corruptPath = join(root, "corrupt.json");
  await writeFile(corruptPath, '{"version":');
  const corrupt = await reopen(corruptPath, true);
  await runCauseEffect(corrupt.write(NOTION, retained));
  assert.deepEqual(corrupt.read(NOTION)?.tokens, retained.tokens);
  const corruptReplaced = { ok: true };

  let refusedFile: { ok: boolean; skipped?: string } = { ok: true, skipped: "running as root" };
  if (process.getuid?.() !== 0) {
    const refusedPath = join(root, "refused.json");
    await writeEnvelope(refusedPath, lockedRows);
    await chmod(refusedPath, 0o000);
    const refused = new McpOAuthStore(refusedPath, current);
    assert.ok(await Effect.runPromise(refused.load()));
    await expectUnreadable(refused.write(NOTION, tokens("notion")));
    await runCauseEffect(refused.clear(NOTION));
    await chmod(refusedPath, 0o600);
    await expectRows(refusedPath, lockedRows);
    refusedFile = { ok: true };
  }

  const mcpUrl = `${auth.base}/mcp`;
  const resource = normalizeResource(mcpUrl);
  assert.ok(resource);
  const retrySignIn = async (filename: string, peer: string, encrypted: string, unreadable: boolean) => {
    const path = join(root, filename);
    const original = { [resource]: old("local"), [peer]: encrypted };
    await writeEnvelope(path, original);
    const store = await reopen(path, unreadable);
    const before = store.read(peer);
    await connect(store, mcpUrl, "cancel");
    await expectRows(path, original);
    assert.deepEqual(store.read(peer), before);
    assert.equal(store.read(resource)?.tokens, undefined);
    await connect(store, mcpUrl, "sign-in");
    const rows = await servers(path);
    assert.equal(rows[peer], encrypted);
    assert.notEqual(rows[resource], original[resource]);
    const saved = await reopen(path);
    assert.deepEqual(saved.read(peer), before);
    const account = saved.read(resource);
    assert.equal(account?.tokens?.access_token, "access-signed-in");
    assert.equal(account?.client?.client_id, "registered");
    assert.equal(account?.discovery?.authorizationServerUrl, auth.base);
    return saved;
  };

  await retrySignIn("connect.json", VERCEL, old("vercel"), true);
  const connectRecovers = { ok: true, cancelKeptRows: 2, recovered: "local", kept: VERCEL };
  const existing = tokens("notion");
  const recoveredPair = await retrySignIn("mixed-connect.json", NOTION, encryptRecord("current", existing), false);
  assert.deepEqual(recoveredPair.read(NOTION)?.tokens, existing.tokens);
  const mixedConnectRecovers = { ok: true, kept: NOTION, recovered: "local" };

  const work = mcpAccountUrl(mcpUrl, "work");
  const personal = mcpAccountUrl(mcpUrl, "personal");
  const workKey = mcpOAuthAccountKey(work);
  const personalKey = mcpOAuthAccountKey(personal);
  assert.ok(workKey && personalKey);
  assert.equal(mcpOAuthAccountKey(mcpUrl), resource);
  assert.equal(new Set([resource, workKey, personalKey]).size, 3);
  const accountsPath = join(root, "accounts.json");
  const accounts = await reopen(accountsPath);
  const sentBefore = auth.seen.length;
  await connect(accounts, mcpUrl, "sign-in", "plain");
  await connect(accounts, work, "sign-in", "work");
  await connect(accounts, personal, "sign-in", "personal");
  const signedIn = await servers(accountsPath);
  const third = mcpAccountUrl(mcpUrl, "third");
  await connect(accounts, third, "cancel");
  const afterCancel = await servers(accountsPath);
  for (const [key, row] of Object.entries(signedIn)) assert.equal(afterCancel[key], row);
  const thirdKey = mcpOAuthAccountKey(third);
  assert.ok(thirdKey);
  assert.equal(accounts.read(thirdKey)?.tokens, undefined);
  const accountsRead = await reopen(accountsPath);
  assert.equal(accountsRead.read(resource)?.tokens?.access_token, "access-plain");
  assert.equal(accountsRead.read(workKey)?.tokens?.access_token, "access-work");
  assert.equal(accountsRead.read(personalKey)?.tokens?.access_token, "access-personal");
  await runCauseEffect(accountsRead.clear(workKey));
  const afterRemove = await reopen(accountsPath);
  assert.equal(afterRemove.read(workKey), null);
  assert.equal(afterRemove.read(resource)?.tokens?.access_token, "access-plain");
  assert.equal(afterRemove.read(personalKey)?.tokens?.access_token, "access-personal");
  const sent = auth.seen.slice(sentBefore);
  assert.ok(sent.some((line) => line.startsWith("/token")));
  assert.ok(sent.every((line) => !line.includes("account-") && !line.includes("%23")));
  const accountsSeparate = {
    ok: true,
    rows: [resource, workKey, personalKey],
    afterRemove: [resource, personalKey],
    requests: sent.length,
  };

  const cases = {
    registrationKeepsRows,
    completedSignInKeepsOthers,
    secondSignInRecoversRest,
    partialDecrypt,
    corruptReplaced,
    refusedFile,
    connectRecovers,
    mixedConnectRecovers,
    accountsSeparate,
  };
  await writeProviderReport(OUT, { ok: true, cases });
  process.stdout.write(`mcp-oauth-store-e2e: ${Object.keys(cases).length} cases passed\n`);
} finally {
  await auth.close();
  await rm(root, { recursive: true, force: true });
}
