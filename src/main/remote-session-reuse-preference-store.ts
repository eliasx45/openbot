import { DEFAULT_REMOTE_SESSION_REUSE_PREFERENCE, type RemoteSessionReusePreference } from "@openbot/contracts/ipc";
import { Schema } from "effect";
import { PreferenceStore } from "./preference-file";

const isReuseFile = Schema.is(Schema.Struct({ version: Schema.Literal(1), keepBetweenRuns: Schema.Boolean }));

function readReuseSetting(value: unknown): RemoteSessionReusePreference | null {
  if (!isReuseFile(value)) return null;
  return { keepBetweenRuns: value.keepBetweenRuns };
}

export function createRemoteSessionReusePreferenceStore(path: string) {
  return new PreferenceStore<RemoteSessionReusePreference>({
    path,
    defaultValue: DEFAULT_REMOTE_SESSION_REUSE_PREFERENCE,
    decode: readReuseSetting,
  });
}

export type RemoteSessionReusePreferenceStore = ReturnType<typeof createRemoteSessionReusePreferenceStore>;
