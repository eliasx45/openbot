// Fork perf harness: an mp4 of the app window through the CDP screencast (page pixels only, so no other
// window or notification of the desktop is in the video, and it works when the window is covered).
// Frames come when the page changes; each frame keeps its own duration, so the video plays in real time
// and a frozen UI shows as a frozen video.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright-core";

export interface Recording {
  stop(): Promise<{ frames: number; seconds: number }>;
}

export async function startRecording(page: Page, mp4Path: string, workDirectory: string): Promise<Recording> {
  rmSync(workDirectory, { recursive: true, force: true });
  mkdirSync(workDirectory, { recursive: true });
  const session: CDPSession = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  const startedAt = Date.now() / 1000;
  session.on("Page.screencastFrame", (frame) => {
    const file = join(workDirectory, `frame-${String(frames.length).padStart(6, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frames.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
    void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 70,
    maxWidth: 1440,
    maxHeight: 900,
    everyNthFrame: 1,
  });
  return {
    stop: async () => {
      const stoppedAt = Date.now() / 1000;
      await session.send("Page.stopScreencast").catch(() => undefined);
      await session.detach().catch(() => undefined);
      if (frames.length === 0) return { frames: 0, seconds: 0 };
      const lines: string[] = [];
      for (const [index, frame] of frames.entries()) {
        const next = frames[index + 1]?.at ?? stoppedAt;
        const begin = index === 0 ? Math.min(frame.at, startedAt) : frame.at;
        lines.push(`file '${frame.file}'`, `duration ${Math.max(0.001, next - begin).toFixed(4)}`);
      }
      const last = frames[frames.length - 1];
      if (last) lines.push(`file '${last.file}'`);
      const list = join(workDirectory, "frames.txt");
      writeFileSync(list, `${lines.join("\n")}\n`);
      execFileSync(
        "ffmpeg",
        [
          "-y",
          "-loglevel",
          "error",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          list,
          "-vf",
          "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-crf",
          "26",
          "-preset",
          "veryfast",
          "-movflags",
          "+faststart",
          mp4Path,
        ],
        { stdio: "inherit" },
      );
      rmSync(workDirectory, { recursive: true, force: true });
      return { frames: frames.length, seconds: Math.round((stoppedAt - startedAt) * 10) / 10 };
    },
  };
}
