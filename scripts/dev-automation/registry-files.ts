import { execFileSync } from "node:child_process";
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs";

export interface DirectoryOwnership {
  uid: number;
  mode: number;
  symbolicLink: boolean;
}

function registryUnavailable(reason: string, options?: ErrorOptions): Error {
  return new Error(
    `${reason}, so dev instances will not be published there. Remove it and start \`bun run dev\` again.`,
    options,
  );
}

function rejectForeignOwner(directory: string): never {
  throw registryUnavailable(`${directory} is not owned by this user`);
}

export function assertOwnerOnlyDirectory(
  directory: string,
  stats: DirectoryOwnership,
  owner = process.getuid?.(),
): void {
  if (stats.symbolicLink || (owner !== undefined && stats.uid !== owner)) rejectForeignOwner(directory);
  if ((stats.mode & 0o077) !== 0) {
    throw new Error(
      `${directory} is accessible to other accounts (mode ${(stats.mode & 0o777).toString(8)}). ` +
        "Remove it and start `bun run dev` again: a registry another account can write lets it choose " +
        "which app an automation command drives.",
    );
  }
}

const WINDOWS_ADMINISTRATORS_SID = "S-1-5-32-544";
const WINDOWS_TRUSTED_WRITER_SIDS = [WINDOWS_ADMINISTRATORS_SID, "S-1-5-18", "S-1-3-0"];

const WINDOWS_WRITE_RIGHTS = "0x500D0156";

function powershell(script: string, env: NodeJS.ProcessEnv = process.env) {
  return execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", `$ErrorActionPreference = 'Stop'; ${script}`],
    {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    },
  ).trim();
}

function readWindowsPermissions(directory: string) {
  try {
    const permissions = powershell(
      `
      $principal = [System.Security.Principal.WindowsIdentity]::GetCurrent()
      $security = Get-Acl -LiteralPath $env:OPENBOT_REGISTRY_DIRECTORY
      $identityType = [System.Security.Principal.SecurityIdentifier]
      $security.GetOwner($identityType).Value
      $principal.User.Value
      foreach ($ace in $security.GetAccessRules($true, $true, $identityType)) {
        if ($ace.AccessControlType -ne 'Allow') { continue }
        if (([int]$ace.FileSystemRights -band ${WINDOWS_WRITE_RIGHTS}) -ne 0) { $ace.IdentityReference.Value }
      }
    `,
      { ...process.env, OPENBOT_REGISTRY_DIRECTORY: directory },
    );
    const [owner, user, ...writers] = permissions.split(/\s+/u);
    return { owner, user, writers };
  } catch (cause) {
    throw registryUnavailable(`Could not read the permissions of ${directory}`, { cause });
  }
}

function assertWindowsOwnerOnlyDirectory(directory: string): void {
  const { owner, user, writers } = readWindowsPermissions(directory);
  if (!user || !owner) rejectForeignOwner(directory);
  if (owner !== WINDOWS_ADMINISTRATORS_SID && owner !== user) rejectForeignOwner(directory);
  const allowed = new Set([user, ...WINDOWS_TRUSTED_WRITER_SIDS]);
  const otherWriters = writers.filter((sid) => !allowed.has(sid));
  if (otherWriters.length > 0) {
    throw new Error(
      `${directory} is writable by other accounts (${otherWriters.join(", ")}). ` +
        "Remove it and start `bun run dev` again: a registry another account can write lets it choose " +
        "which app an automation command drives.",
    );
  }
}

export function assertRegistryDirectoryOwnership(directory: string): void {
  const stats = lstatSync(directory);
  const ownership = { uid: stats.uid, mode: stats.mode, symbolicLink: stats.isSymbolicLink() };
  if (process.platform === "win32" && !ownership.symbolicLink) assertWindowsOwnerOnlyDirectory(directory);
  else assertOwnerOnlyDirectory(directory, ownership);
}

export function ensureOwnerOnlyDirectory(directory: string): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    chmodSync(directory, 0o700);
  } catch {}
  assertRegistryDirectoryOwnership(directory);
}

export function writeRegistryFile(target: string, contents: string): void {
  const staging = `${target}.${process.pid}.tmp`;
  rmSync(staging, { force: true });
  const handle = openSync(staging, "wx", 0o600);
  try {
    writeFileSync(handle, contents, "utf8");
  } finally {
    closeSync(handle);
  }
  renameSync(staging, target);
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const PROCESS_START_GRACE_MS = 2_000;

export function isRecordedProcess(record: { startedAt: number }, processStartedAt: number | null): boolean {
  if (processStartedAt === null) return true;
  return processStartedAt <= record.startedAt + PROCESS_START_GRACE_MS;
}

export function readProcessStartedAt(pid: number): number | null {
  if (process.platform === "win32") return readWindowsProcessStartedAt(pid);
  try {
    const reported = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8",
      timeout: 2_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const parsed = Date.parse(reported);
    return Number.isNaN(parsed) ? null : parsed;
  } catch {
    return null;
  }
}

export function isLiveRecordedProcess(entry: { pid: number; startedAt: number }): boolean {
  if (!isProcessAlive(entry.pid)) return false;
  return isRecordedProcess(entry, readProcessStartedAt(entry.pid));
}

function readWindowsProcessStartedAt(pid: number): number | null {
  try {
    const reported = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Process -Id ${pid}).StartTime.ToUniversalTime().ToString('o')`,
      ],
      { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const parsed = Date.parse(reported);
    return Number.isNaN(parsed) ? null : parsed;
  } catch {
    return null;
  }
}

export type RecordedProcessState = "live" | "gone" | "unverified";

export function verifyRecordedProcess(
  entry: { pid: number; startedAt: number },
  readStartedAt: (pid: number) => number | null = readProcessStartedAt,
): RecordedProcessState {
  if (!isProcessAlive(entry.pid)) return "gone";
  const startedAt = readStartedAt(entry.pid);
  if (startedAt === null) return "unverified";
  return isRecordedProcess(entry, startedAt) ? "live" : "gone";
}

function hasWindowsChildProcess(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    const result = powershell(`
      $parent = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}'
      foreach ($child in (Get-CimInstance -ClassName Win32_Process -Filter 'ParentProcessId = ${pid}')) {
        if (!$parent -or $child.CreationDate -lt $parent.CreationDate) {
          'alive'
          break
        }
      }
    `);
    return result === "alive";
  } catch {
    return false;
  }
}

export function isProcessGroupAlive(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32") {
    return hasWindowsChildProcess(pid);
  }
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export function outlivedProcessGroup(pid: number, platform: NodeJS.Platform = process.platform): boolean {
  return (platform === "win32" || !processExists(pid)) && isProcessGroupAlive(pid, platform);
}
