import { describe, expect, it, vi } from "vitest";
import { startVideoScrub } from "./video-scrub";

class FakeVideo extends EventTarget {
  paused = false;
  ended = false;
  seeking = false;
  seeks: number[] = [];
  private time = 0;
  pause = vi.fn(() => {
    this.paused = true;
  });
  play = vi.fn(() => {
    this.paused = false;
    return Promise.resolve();
  });
  get currentTime(): number {
    return this.time;
  }
  set currentTime(value: number) {
    this.time = value;
    this.seeking = true;
    this.seeks.push(value);
  }
  land(): void {
    this.seeking = false;
    this.dispatchEvent(new Event("seeked"));
  }
}

function fake(paused = false): FakeVideo {
  const video = new FakeVideo();
  video.paused = paused;
  return video;
}

describe("startVideoScrub", () => {
  it("shows the frame under the thumb at once while dragging", () => {
    const video = fake();
    const scrub = startVideoScrub(video);
    scrub.move(1.5);
    expect(video.seeks).toEqual([1.5]);
  });

  it("collapses moves made during a running seek into one seek to the newest spot", () => {
    const video = fake();
    const scrub = startVideoScrub(video);
    scrub.move(1);
    scrub.move(2);
    scrub.move(3);
    scrub.move(4);
    expect(video.seeks).toEqual([1]);
    video.land();
    expect(video.seeks).toEqual([1, 4]);
    video.land();
    expect(video.seeks).toEqual([1, 4]);
  });

  it("pauses a playing video for the drag and resumes it on release at the exact spot", () => {
    const video = fake(false);
    const scrub = startVideoScrub(video);
    expect(video.pause).toHaveBeenCalledOnce();
    scrub.move(2);
    scrub.move(5);
    scrub.end(5.25);
    expect(video.seeks.at(-1)).toBe(5.25);
    expect(video.play).toHaveBeenCalledOnce();
    video.land();
    expect(video.seeks.at(-1)).toBe(5.25);
  });

  it("leaves a paused video paused", () => {
    const video = fake(true);
    const scrub = startVideoScrub(video);
    scrub.move(3);
    scrub.end(3);
    expect(video.pause).not.toHaveBeenCalled();
    expect(video.play).not.toHaveBeenCalled();
    expect(video.seeks).toEqual([3]);
  });

  it("ignores moves after the release", () => {
    const video = fake(true);
    const scrub = startVideoScrub(video);
    scrub.end(1);
    scrub.move(9);
    expect(video.seeks).toEqual([1]);
  });
});
