import { readFile, rm } from "node:fs/promises";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect, Schema, Semaphore } from "effect";
import { writeFileAtomically } from "../backend/atomic-json-file";

const sessionRecord = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  expiresAt: Schema.Finite,
});
const isSession = Schema.is(sessionRecord);

export type CachedRemoteSession = typeof sessionRecord.Type;

interface SessionCipher {
  canPersist(): boolean;
  encrypt(plaintext: string): Buffer;
  decrypt(ciphertext: Buffer): string;
}

export interface RemoteSessionCacheOptions extends SessionCipher {
  enabled?: boolean;
  path: string;
}

interface AccountSessions {
  readonly principalId: string;
  readonly hosts: Map<string, CachedRemoteSession>;
  signalUrl: string | null;
}

function savedEndpoint(input: unknown): string | null {
  if (!isString(input)) return null;
  const url = URL.parse(input);
  return url?.protocol === "ws:" || url?.protocol === "wss:" ? input : null;
}

function readAccount(plaintext: string): AccountSessions | null {
  const data = JSON.parse(plaintext);
  if (!isDynamicRecord(data) || data.version !== 1) return null;
  const { principalId, sessions, signalUrl } = data;
  if (!isString(principalId) || !isDynamicRecord(sessions)) return null;
  const hosts = new Map<string, CachedRemoteSession>();
  for (const [host, value] of Object.entries(sessions)) {
    if (isSession(value)) hosts.set(host, { sessionId: value.sessionId, expiresAt: value.expiresAt });
  }
  return { principalId, hosts, signalUrl: savedEndpoint(signalUrl) };
}

function encodeAccount(account: AccountSessions, cipher: SessionCipher): string {
  const plaintext = JSON.stringify({
    version: 1,
    principalId: account.principalId,
    signalUrl: account.signalUrl,
    sessions: Object.fromEntries(account.hosts),
  });
  return cipher.encrypt(plaintext).toString("base64");
}

export class RemoteSessionCache {
  readonly #file: RemoteSessionCacheOptions;
  readonly #access = Semaphore.makeUnsafe(1);
  #account: AccountSessions | null = null;
  #initialized = false;
  #reuse: boolean;

  constructor(file: RemoteSessionCacheOptions) {
    this.#file = file;
    this.#reuse = file.enabled ?? true;
  }

  canPersist(): boolean {
    try {
      return this.#reuse && this.#file.canPersist();
    } catch {
      return false;
    }
  }

  #lookup(principalId: string): AccountSessions | null {
    if (this.#reuse && principalId === this.#account?.principalId) return this.#account;
    return null;
  }

  get(principalId: string, hostId: string): CachedRemoteSession | null {
    return this.#lookup(principalId)?.hosts.get(hostId) ?? null;
  }

  signalUrl(principalId: string): string | null {
    return this.#lookup(principalId)?.signalUrl ?? null;
  }

  load(): Effect.Effect<void> {
    return this.#initialized ? Effect.void : this.#access.withPermit(this.#initialize());
  }

  setEnabled(enabled: boolean): Effect.Effect<void> {
    return this.#modify(() => {
      this.#reuse = enabled;
      return true;
    });
  }

  set(principalId: string, hostId: string, session: CachedRemoteSession, signalUrl: string): Effect.Effect<void> {
    return this.#modify(() => {
      const { sessionId, expiresAt } = session;
      if (this.#account?.principalId !== principalId) {
        this.#account = { principalId, signalUrl, hosts: new Map() };
      }
      const account = this.#account;
      const previous = account.hosts.get(hostId);
      if (previous?.sessionId === sessionId && previous.expiresAt === expiresAt && account.signalUrl === signalUrl)
        return false;
      account.hosts.set(hostId, { sessionId, expiresAt });
      account.signalUrl = signalUrl;
      return this.#reuse;
    });
  }

  delete(hostId: string): Effect.Effect<void> {
    return this.#modify(() => this.#account?.hosts.delete(hostId) === true && this.#reuse);
  }

  clear(): Effect.Effect<void> {
    return this.#modify(() => {
      this.#account = null;
      return this.#reuse;
    });
  }

  #removeFile(): Effect.Effect<void> {
    return Effect.ignore(Effect.tryPromise(() => rm(this.#file.path, { force: true })));
  }

  readonly #initialize = Effect.fn("RemoteSessionCache.initialize")(function* (this: RemoteSessionCache) {
    if (this.#initialized) return;
    if (this.#reuse) {
      const file = this.#file;
      this.#account = yield* Effect.tryPromise(async () => {
        const encrypted = await readFile(file.path, "utf8");
        return readAccount(file.decrypt(Buffer.from(encrypted, "base64")));
      }).pipe(Effect.orElseSucceed(() => null));
    } else {
      yield* this.#removeFile();
    }
    this.#initialized = true;
  });

  #modify(change: () => boolean): Effect.Effect<void> {
    const update = Effect.gen({ self: this }, function* () {
      yield* this.#initialize();
      if (!change()) return;
      const account = this.#account;
      if (!account?.hosts.size || !this.canPersist()) return yield* this.#removeFile();
      const file = this.#file;
      yield* Effect.try(() => encodeAccount(account, file)).pipe(
        Effect.flatMap((data) => writeFileAtomically(file.path, data, { createDirectory: true })),
        Effect.ignore,
      );
    });
    return this.#access.withPermit(update);
  }
}
