#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { z } from "zod";

const DEADLINE_MS = 12 * 60_000;
const electronBinary = z.string().parse(createRequire(import.meta.url)("electron"));
const electron = spawn(electronBinary, process.argv.slice(2), { stdio: "inherit" });

const deadline = setTimeout(() => {
  process.stderr.write(`Electron did not end in ${DEADLINE_MS / 1_000} seconds. The smoke test stops it.\n`);
  electron.kill("SIGKILL");
}, DEADLINE_MS);

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => electron.kill(signal));

electron.once("error", (error) => {
  throw error;
});
electron.once("exit", (code) => {
  clearTimeout(deadline);
  process.exit(code ?? 1);
});
