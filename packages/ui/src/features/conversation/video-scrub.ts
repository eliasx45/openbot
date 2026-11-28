/**
 * Fork: live scrubbing for the chat video player. While the seek slider is dragged, the picture
 * follows the thumb like a native player: the video is paused for the drag, each move seeks at
 * once when no seek is running, and moves made during a running seek collapse into one seek to the
 * newest position when it lands, so the decoder never works through a stale queue. The release
 * seeks to the exact spot and resumes playback when the video was playing.
 */
export interface VideoScrub {
  move(seconds: number): void;
  end(seconds: number): void;
}

export interface ScrubbableVideo {
  readonly paused: boolean;
  readonly ended: boolean;
  readonly seeking: boolean;
  currentTime: number;
  pause(): void;
  play(): Promise<void>;
  addEventListener(type: "seeked", listener: () => void): void;
  removeEventListener(type: "seeked", listener: () => void): void;
}

export function startVideoScrub(video: ScrubbableVideo): VideoScrub {
  const resume = !video.paused && !video.ended;
  if (resume) video.pause();
  let pending: number | null = null;
  let done = false;

  const seek = (seconds: number) => {
    pending = null;
    if (video.currentTime !== seconds) video.currentTime = seconds;
  };
  const onSeeked = () => {
    if (done || pending === null) return;
    seek(pending);
  };
  video.addEventListener("seeked", onSeeked);

  return {
    move(seconds) {
      if (done) return;
      if (video.seeking) pending = seconds;
      else seek(seconds);
    },
    end(seconds) {
      if (done) return;
      done = true;
      video.removeEventListener("seeked", onSeeked);
      pending = null;
      if (video.currentTime !== seconds) video.currentTime = seconds;
      if (resume) void video.play().catch(() => undefined);
    },
  };
}
