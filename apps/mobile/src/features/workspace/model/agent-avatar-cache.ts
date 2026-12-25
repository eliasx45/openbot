import { AVATAR_MIME_TYPES, avatarFileExtension } from "@openbot/contracts/avatar-images";
import { Directory, File, Paths } from "expo-file-system";
import { AppState } from "react-native";

const capacity = 20 * 1024 ** 2;
const recountAt = capacity - 2 * 1024 ** 2;
const suffixes = AVATAR_MIME_TYPES.map((mime) => ({ mime, suffix: `.${avatarFileExtension(mime)}` }));
const index = new Map<string, { url: string; uri: string | null }>();
let bytesOnDisk: number | undefined;

function invalidatePictures() {
  index.clear();
  bytesOnDisk = undefined;
}

AppState.addEventListener("change", (status) => {
  if (status === "active") invalidatePictures();
});

function safeName(raw: string) {
  return raw.replace(/^\.+|[^\w.-]/gu, "_");
}

function pictureDirectory(...parts: string[]) {
  return new Directory(Paths.cache, "agent-avatars-v1", ...parts.map(safeName));
}

function accountForWrite(size: number) {
  if (bytesOnDisk !== undefined && bytesOnDisk + size <= recountAt) {
    bytesOnDisk += size;
    return;
  }
  const pending = [pictureDirectory()];
  const items: { file: File; size: number; time: number }[] = [];
  let used = 0;
  while (pending.length) {
    const folder = pending.pop();
    if (!folder) break;
    for (const child of folder.list()) {
      if (child instanceof Directory) pending.push(child);
      else {
        const bytes = child.size;
        items.push({ file: child, size: bytes, time: child.modificationTime ?? 0 });
        used += bytes;
      }
    }
  }
  if (used > capacity) {
    index.clear();
    for (const item of items.sort((a, b) => a.time - b.time)) {
      item.file.delete();
      used -= item.size;
      if (used <= capacity) break;
    }
  }
  bytesOnDisk = used;
}

function readVersion(url: string) {
  const value = new URL(url).searchParams.get("v");
  return value ? safeName(value) : null;
}

function readCached(parts: string[], url: string) {
  const key = JSON.stringify(parts);
  const cached = index.get(key);
  if (cached?.url === url) return cached.uri;
  try {
    const version = readVersion(url);
    if (!version) return null;
    const directory = pictureDirectory(...parts);
    let uri: string | null = null;
    for (const { suffix } of suffixes) {
      const candidate = new File(directory, version + suffix);
      if (!candidate.exists) continue;
      uri = candidate.uri;
      break;
    }
    index.set(key, { url, uri });
    return uri;
  } catch {
    return null;
  }
}

function persist(parts: string[], url: string, data: string) {
  const format = suffixes.find(({ mime }) => data.startsWith(`data:${mime};base64,`));
  if (!format) return data;
  const content = data.slice(data.indexOf(",") + 1);
  if (!content) return data;
  try {
    const version = readVersion(url);
    if (!version) return data;
    const directory = pictureDirectory(...parts);
    directory.create({ idempotent: true, intermediates: true });
    const destination = new File(directory, version + format.suffix);
    const staging = new File(directory, `${destination.name}.tmp`);
    staging.writeSync(content, { encoding: "base64" });
    staging.moveSync(destination, { overwrite: true });
    for (const old of directory.list()) {
      if (old instanceof File && old.name !== destination.name) old.delete();
    }
    accountForWrite(destination.size);
    index.set(JSON.stringify(parts), { url, uri: destination.uri });
    return destination.uri;
  } catch {
    invalidatePictures();
    return data;
  }
}

export function savedChannelImage(server: string, channel: string, url: string) {
  return readCached([server, "_channels", channel], url);
}

export function saveChannelImage(server: string, channel: string, url: string, data: string) {
  return persist([server, "_channels", channel], url, data);
}

export function savedAgentAvatar(server: string, agent: string, url: string) {
  return readCached([server, agent], url);
}

function saveAgentAvatar(server: string, agent: string, url: string, data: string) {
  const uri = persist([server, agent], url, data);
  if (uri !== data && savedAgentAvatarNotice === null)
    savedAgentAvatarNotice = setTimeout(noticeSavedAgentAvatars, SAVED_NOTICE_DELAY_MS);
  return uri;
}

export function avatarForQuery(server: string | undefined, agent: string | undefined, url: string | null | undefined) {
  if (!server || !agent || !url) return undefined;
  return () => savedAgentAvatar(server, agent, url) ?? undefined;
}

export function saveUploadedAvatar(
  server: string,
  agent: string,
  url: string,
  image: { mimeType: string; base64: string },
) {
  return saveAgentAvatar(server, agent, url, `data:${image.mimeType};base64,${image.base64}`);
}

const SAVED_NOTICE_DELAY_MS = 1_000;
let savedAgentAvatars = 0;
let savedAgentAvatarNotice: ReturnType<typeof setTimeout> | null = null;
const savedAgentAvatarListeners = new Set<() => void>();

function noticeSavedAgentAvatars() {
  savedAgentAvatarNotice = null;
  savedAgentAvatars += 1;
  for (const listener of savedAgentAvatarListeners) listener();
}

export function subscribeSavedAgentAvatars(listener: () => void): () => void {
  savedAgentAvatarListeners.add(listener);
  return () => savedAgentAvatarListeners.delete(listener);
}

export function savedAgentAvatarCount() {
  return savedAgentAvatars;
}

export async function agentAvatarDataUrl(location: string) {
  if (location.startsWith("data:")) return location;
  const source = new File(location);
  const format = suffixes.find(({ suffix }) => source.name.endsWith(suffix));
  if (format === undefined) throw new Error("The agent avatar has an unknown type.");
  const encoded = await source.base64();
  return `data:${format.mime};base64,${encoded}`;
}

function removePictures(...parts: string[]) {
  invalidatePictures();
  try {
    const directory = pictureDirectory(...parts);
    if (directory.exists) directory.delete();
  } catch {}
}

export const deleteServerAvatars = (server: string) => removePictures(server);
export const deleteAgentAvatars = () => removePictures();
