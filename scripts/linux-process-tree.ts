import { readdirSync, readFileSync } from "node:fs";

export interface LinuxProcess {
  pid: number;
  parent: number;
  started: string;
  ticks: number;
}

export function readLinuxProcess(pid: number): LinuxProcess | undefined {
  try {
    const record = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = record
      .slice(record.lastIndexOf(")") + 1)
      .trim()
      .split(/\s+/u);
    const started = fields[19];
    if (!started) return;
    const parent = Number(fields[1]);
    const ticks = Number(fields[11]) + Number(fields[12]);
    return { pid, parent, started, ticks };
  } catch {
    return;
  }
}

export function linuxProcessTree(rootPid: number): LinuxProcess[] {
  const root = readLinuxProcess(rootPid);
  if (!root) return [];
  const children = new Map<number, LinuxProcess[]>();
  for (const item of readdirSync("/proc", { withFileTypes: true })) {
    if (!item.isDirectory() || !/^\d+$/u.test(item.name)) continue;
    const entry = readLinuxProcess(Number(item.name));
    if (!entry || entry.pid === rootPid) continue;
    const siblings = children.get(entry.parent);
    if (siblings) siblings.push(entry);
    else children.set(entry.parent, [entry]);
  }
  const tree = [root];
  for (const process of tree) {
    const branch = children.get(process.pid);
    if (branch) tree.push(...branch);
  }
  return tree;
}
