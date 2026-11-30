// Fork (docs/fork/FEATURES.md, "video-comments"): the full-screen review session (frame-exact seeks, one
// add per doubled click or key), video comments in the chat's comment pile, their stored frames, and
// the restart of a draft that holds them.
import type { DraftAttachment } from "@openbot/contracts/ipc";
import type { SelectionNote } from "@openbot/contracts/selection-instruction";
import type { VideoCommentFrame } from "@openbot/contracts/video-comments";
import {
  saveVideoCommentFrame,
  trackVideoCommentFrame,
  videoCommentPng,
} from "@openbot/ui/features/conversation/video-review/video-comment-frames";
import type { VideoReviewApi } from "@openbot/ui/features/conversation/video-review/video-review-context";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVideoReviewSession } from "../../../packages/ui/src/features/conversation/video-review/video-review-session";
import { readStoredComposerDrafts } from "./features/conversation/composer-draft-storage";
import type { ComposerDraft } from "./features/conversation/conversation-types";
import {
  createVideoCommentActions,
  importVideoCommentFrames,
  isVideoCommentFrameAttachment,
} from "./features/conversation/stores/video-comment-actions";

const SOURCE = { attachmentId: "att-1", name: "compare_v19.mp4" };

function fakeVideo() {
  const video = document.createElement("video");
  const state: { time: number; paused: boolean; seeking: boolean; sets: number[] } = {
    time: 0,
    paused: true,
    seeking: false,
    sets: [],
  };
  Object.defineProperty(video, "currentTime", {
    get: () => state.time,
    set: (value: number) => {
      state.time = value;
      state.seeking = true;
      state.sets.push(value);
    },
  });
  Object.defineProperty(video, "paused", { get: () => state.paused });
  Object.defineProperty(video, "seeking", { get: () => state.seeking });
  Object.defineProperty(video, "videoWidth", { get: () => 3840 });
  Object.defineProperty(video, "videoHeight", { get: () => 2160 });
  video.pause = () => {
    state.paused = true;
  };
  video.play = () => {
    state.paused = false;
    return Promise.resolve();
  };
  const seeked = () => {
    state.seeking = false;
    video.dispatchEvent(new Event("seeked"));
  };
  return { video, state, seeked };
}

function fakeApi() {
  const comments: Array<{ id: string; note: string; video: VideoCommentFrame }> = [];
  const [version, setVersion] = createSignal(0);
  const api: VideoReviewApi = {
    available: () => true,
    comments: (attachmentId) => {
      version();
      return comments.filter((comment) => comment.video.attachmentId === attachmentId);
    },
    add: vi.fn((input) => {
      const id = `c${comments.length + 1}`;
      comments.push({ id, ...input });
      setVersion((value) => value + 1);
      return id;
    }),
    update: vi.fn((id, input) => {
      const index = comments.findIndex((comment) => comment.id === id);
      if (index < 0) return false;
      comments[index] = { id, ...input };
      setVersion((value) => value + 1);
      return true;
    }),
    remove: vi.fn((id) => {
      const index = comments.findIndex((comment) => comment.id === id);
      if (index >= 0) comments.splice(index, 1);
      setVersion((value) => value + 1);
    }),
  };
  return { api, comments };
}

const MESSAGES = { added: (count: number) => `added ${count}`, saved: "saved", refused: "refused" };

function session() {
  const { video, state, seeked } = fakeVideo();
  const { api, comments } = fakeApi();
  let dispose = () => {};
  const review = createRoot((done) => {
    dispose = done;
    return createVideoReviewSession({
      api: () => api,
      source: () => SOURCE,
      src: () => undefined,
      video: () => video,
      dragged: () => null,
      duration: () => 60,
    });
  });
  // the layer listens to the video for the session (VideoReviewLayer)
  video.addEventListener("seeked", () => review.onSeeked());
  return { review, video, state, seeked, api, comments, dispose };
}

describe("the full-screen review session", () => {
  let now = 1_000;
  beforeEach(() => {
    now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });

  it("shows the exact frame asked for, and keeps only the newest frame while a 4K seek runs", () => {
    const { review, state, seeked, dispose } = session();
    review.seekFrame(363);
    flush();
    expect(review.frame()).toBe(363);
    expect(state.sets).toEqual([(363 + 0.5) / 30]);
    review.stepFrames(1);
    review.stepFrames(1);
    review.stepFrames(1);
    flush();
    expect(review.frame()).toBe(366);
    expect(state.sets).toHaveLength(1);
    seeked();
    expect(state.sets).toEqual([(363 + 0.5) / 30, (366 + 0.5) / 30]);
    seeked();
    flush();
    expect(review.frame()).toBe(366);
    review.stepSeconds(-1);
    flush();
    expect(review.frame()).toBe(336);
    dispose();
  });

  it("adds one comment for a doubled click or a held Enter, with its frame, note and drawing", () => {
    const { review, api, comments, seeked, dispose } = session();
    review.seekFrame(363);
    seeked();
    expect(review.compose()).toBe(true);
    review.setNote("  logo too big ");
    review.addMark({
      kind: "arrow",
      points: [
        [0.1, 0.1],
        [0.4, 0.4],
      ],
      color: 0,
      size: 1,
    });
    flush();
    expect(review.save(MESSAGES)).toBe("c1");
    expect(review.save(MESSAGES)).toBeNull();
    // a held Enter: it does not open a new comment for 600 ms
    expect(review.compose()).toBe(false);
    now += 700;
    expect(review.compose()).toBe(true);
    flush();
    expect(review.save(MESSAGES)).toBeNull();
    expect(api.add).toHaveBeenCalledTimes(1);
    expect(comments[0]).toMatchObject({
      note: "logo too big",
      video: { attachmentId: "att-1", name: "compare_v19.mp4", fps: 30, frame: 363 },
    });
    expect(comments[0]?.video.marks).toHaveLength(1);
    dispose();
  });

  it("opens a comment at its frame with its drawing; edits and deletes it", () => {
    const { review, api, comments, state, seeked, dispose } = session();
    review.seekFrame(90);
    seeked();
    review.compose();
    review.addMark({
      kind: "rect",
      points: [
        [0.2, 0.2],
        [0.3, 0.3],
      ],
      color: 1,
      size: 2,
    });
    review.save(MESSAGES);
    review.seekFrame(10);
    seeked();
    now += 700;
    flush();
    review.open("c1");
    flush();
    expect(state.time).toBe((90 + 0.5) / 30);
    expect(review.draft()).toMatchObject({ id: "c1", frame: 90, note: "" });
    expect(review.draft()?.marks).toHaveLength(1);
    review.setNote("yellow box");
    review.undo();
    expect(review.draft()?.marks).toHaveLength(1);
    review.addMark({ kind: "step", points: [[0.5, 0.5]], color: 0, size: 1, step: 1 });
    review.undo();
    expect(review.draft()?.marks).toHaveLength(1);
    review.redo();
    expect(review.draft()?.marks).toHaveLength(2);
    expect(review.save(MESSAGES)).toBe("c1");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(comments).toHaveLength(1);
    expect(comments[0]?.note).toBe("yellow box");
    expect(comments[0]?.video.marks).toHaveLength(2);
    review.remove("c1");
    expect(api.remove).toHaveBeenCalledWith("c1");
    expect(comments).toHaveLength(0);
    dispose();
  });

  it("does not save an empty comment, and an empty one closes when the video plays", () => {
    const { review, api, dispose } = session();
    review.compose();
    expect(review.canSave()).toBe(false);
    expect(review.save(MESSAGES)).toBeNull();
    review.onPlay();
    expect(review.draft()).toBeNull();
    expect(api.add).not.toHaveBeenCalled();
    dispose();
  });

  it("puts a range on the comment with I and ⇧O", () => {
    const { review, comments, seeked, dispose } = session();
    review.seekFrame(363);
    seeked();
    review.markIn();
    review.seekFrame(430);
    seeked();
    review.markOut();
    review.compose();
    review.setNote("this part drags");
    review.save(MESSAGES);
    expect(comments[0]?.video.range).toEqual({ in: 363, out: 430 });
    expect(review.range()).toBeNull();
    dispose();
  });
});

describe("video comments in the chat's comment pile", () => {
  const target = { agentId: "agent-1", serverId: "local" };
  const key = "agent-1";

  function actions(channel = false) {
    const [drafts, setDrafts] = createSignal<Record<string, ComposerDraft>>({});
    const currentDraft = () =>
      drafts()[Object.keys(drafts())[0] ?? ""] ?? { text: "", attachments: [], replyToMessageId: null };
    const api = createVideoCommentActions({
      channel,
      drafts,
      currentTarget: () => target,
      currentDraft,
      setDrafts,
      currentEditingDeliveryId: () => null,
    });
    return { api, drafts, currentDraft };
  }

  const video = (frame: number): VideoCommentFrame => ({ ...SOURCE, fps: 30, frame, marks: [] });

  it("adds, edits and removes entries named by video, timecode and frame", () => {
    const { api, currentDraft, drafts } = actions();
    const first = api.add({ note: "logo too big", video: video(363) });
    flush();
    const second = api.add({
      note: "",
      video: { ...video(600), marks: [{ kind: "pen", points: [[0, 0]], color: 0, size: 1 }] },
    });
    flush();
    expect(api.add({ note: " ", video: video(700) })).toBeNull();
    expect(Object.keys(drafts())).toEqual([key]);
    expect(currentDraft().selectionNotes?.map((note) => [note.quote, note.note, note.quoteId])).toEqual([
      ["compare_v19.mp4 @ 00:12.03 (frame 363)", "logo too big", "attachment-file:att-1/compare_v19.mp4"],
      ["compare_v19.mp4 @ 00:20.00 (frame 600)", "", "attachment-file:att-1/compare_v19.mp4"],
    ]);
    expect(api.update(first ?? "", { note: "smaller logo", video: video(364) })).toBe(true);
    flush();
    expect(currentDraft().selectionNotes?.[0]).toMatchObject({
      note: "smaller logo",
      quote: "compare_v19.mp4 @ 00:12.04 (frame 364)",
    });
    expect(api.comments("att-1").map((comment) => comment.id)).toEqual([first, second]);
    expect(api.comments("other")).toEqual([]);
    api.remove(second ?? "");
    flush();
    expect(currentDraft().selectionNotes).toHaveLength(1);
  });

  it("is not offered in a channel", () => {
    const { api } = actions(true);
    expect(api.available()).toBe(false);
    expect(api.add({ note: "x", video: video(1) })).toBeNull();
  });
});

describe("the annotated frames that go with the send", () => {
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => "blob:frame");
    URL.revokeObjectURL = vi.fn();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const note = (id: string, frame: number): SelectionNote => ({
    id,
    quoteId: "attachment-file:att-1/compare_v19.mp4",
    quote: `frame ${frame}`,
    note: "n",
    video: { ...SOURCE, fps: 30, frame, marks: [] },
  });
  const attachment = (id: string, name: string): DraftAttachment => ({
    id,
    name,
    size: 10,
    kind: "image",
    mimeType: "image/png",
    previewKind: "image",
    previewUrl: null,
  });

  it("waits for a running export, attaches each PNG in pile order, and refuses a doubled send", async () => {
    await saveVideoCommentFrame("p1", new Blob(["png-1"], { type: "image/png" }), new Blob(["t"]));
    let finish = () => {};
    trackVideoCommentFrame(
      "p2",
      new Promise<void>((resolve) => {
        finish = () =>
          void saveVideoCommentFrame("p2", new Blob(["png-2"], { type: "image/png" }), new Blob(["t"])).then(resolve);
      }),
    );
    const draft: ComposerDraft = {
      text: "",
      attachments: [],
      replyToMessageId: null,
      selectionNotes: [note("p1", 363), { id: "plain", quoteId: "m", quote: "q", note: "text" }, note("p2", 600)],
    };
    const files: File[] = [];
    const importFiles = vi.fn(async (list: File[]) => {
      files.push(...list);
      return list.map((file, index) => attachment(`draft-${index}`, file.name));
    });
    const running = importVideoCommentFrames(draft, importFiles);
    expect(await importVideoCommentFrames(draft, importFiles)).toBeNull();
    finish();
    const result = await running;
    expect(files.map((file) => file.name)).toEqual(["compare_v19 00-12.03 f363.png", "compare_v19 00-20.00 f600.png"]);
    expect(await files[1]?.text()).toBe("png-2");
    expect(result?.draft.attachments.map((item) => item.id)).toEqual(["draft-0", "draft-1"]);
    expect([...(result?.images ?? new Map())].map(([id, image]) => [id, image.attachmentId])).toEqual([
      ["p1", "draft-0"],
      ["p2", "draft-1"],
    ]);
    expect(isVideoCommentFrameAttachment("draft-1")).toBe(true);
    expect(await videoCommentPng("missing")).toBeUndefined();
  });
});

describe("after a restart", () => {
  it("the pile still holds the video comments with their frame and drawing", () => {
    const stored = {
      agents: {
        "local:agent-1": {
          text: "and the intro",
          selectionNotes: [
            {
              id: "v1",
              quoteId: "attachment-file:att-1/compare_v19.mp4",
              quote: "compare_v19.mp4 @ 00:12.03 (frame 363)",
              note: "logo",
              video: {
                ...SOURCE,
                fps: 30,
                frame: 363,
                marks: [
                  {
                    kind: "ellipse",
                    points: [
                      [0.1, 0.1],
                      [0.2, 0.2],
                    ],
                    color: 2,
                    size: 1,
                  },
                ],
              },
            },
            { id: "s1", quoteId: "m1", quote: "text", note: "plain note" },
          ],
        },
      },
      channels: {},
      threads: {},
    };
    window.localStorage.setItem("openbot:composer-drafts", JSON.stringify(stored));
    const notes = readStoredComposerDrafts().agents["local:agent-1"]?.selectionNotes;
    expect(notes?.[0]?.video).toEqual(stored.agents["local:agent-1"].selectionNotes[0]?.video);
    expect(notes?.[1]).toEqual({ id: "s1", quoteId: "m1", quote: "text", note: "plain note" });
    window.localStorage.removeItem("openbot:composer-drafts");
  });
});

describe("the full-screen chat video", () => {
  const clip = {
    id: "att-1",
    name: "compare_v19.mp4",
    size: 18 * 1024 * 1024,
    kind: "file",
    mimeType: "video/mp4",
    previewKind: "none",
    previewUrl: "openbot-attachment://file/att-1",
  } as const;
  const hidden = { hidden: true };

  /** Opens the player in full screen (jsdom has no popover: the toggle event is what the player reads). */
  function fullScreen() {
    const player = document.querySelector("video")?.closest<HTMLElement>("[popover]");
    if (!player) throw new Error("no player");
    const toggle = new Event("toggle");
    Object.defineProperty(toggle, "newState", { value: "open" });
    player.dispatchEvent(toggle);
    flush();
    return player;
  }

  it("has no comment tools outside a chat, and does not throw there", async () => {
    const { render, screen } = await import("@solidjs/testing-library");
    const { AttachmentCards } = await import("@openbot/ui/features/conversation/AttachmentCards");
    render(() => <AttachmentCards attachments={[clip]} onPreview={vi.fn()} onAction={vi.fn()} />);
    fullScreen();
    expect(screen.queryByRole("button", { name: /Comment on this frame/u, ...hidden })).toBeNull();
    expect(document.querySelector("video")?.getAttribute("crossorigin")).toBe("anonymous");
  });

  it("in a chat: markers for the waiting comments, Comment opens the note, a doubled Add adds one", async () => {
    const { render, fireEvent, screen } = await import("@solidjs/testing-library");
    const { AttachmentCards } = await import("@openbot/ui/features/conversation/AttachmentCards");
    const { VideoReviewContext } = await import("@openbot/ui/features/conversation/video-review/video-review-context");
    const { api, comments } = fakeApi();
    api.add({ note: "first", video: { ...SOURCE, fps: 30, frame: 30, marks: [] } });
    render(() => (
      <VideoReviewContext value={api}>
        <AttachmentCards attachments={[clip]} onPreview={vi.fn()} onAction={vi.fn()} />
      </VideoReviewContext>
    ));
    fullScreen();
    expect(screen.getAllByRole("button", { name: "Comment at 00:01.00", ...hidden })).toHaveLength(1);
    expect(screen.getByText("00:00.00")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Comment on this frame/u, ...hidden }));
    flush();
    const note = screen.getByRole("textbox", { name: "Write a comment… (C)", ...hidden });
    fireEvent.input(note, { target: { value: "second" } });
    flush();
    const add = screen.getByRole("button", { name: "Add comment", ...hidden });
    fireEvent.click(add);
    fireEvent.click(add);
    flush();
    expect(comments.map((comment) => comment.note)).toEqual(["first", "second"]);
    expect(screen.queryByRole("textbox", { name: "Write a comment… (C)", ...hidden })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Comment at /u, ...hidden })).toHaveLength(2);
  });
});
