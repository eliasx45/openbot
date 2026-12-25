// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
  decodeAgentTask,
  decodeAgentTaskReadStates,
  decodeFilePreview,
  decodeOptionalFilePreviewPageUrl,
} from "./conversation-decoding";

const pageUrl = "openbot-visual://preview/b47203c0-4b90-48ad-87e2-d18905b9cf00";

describe("preview response validation", () => {
  const bytes = new TextEncoder().encode("<p>Test</p>");
  const response = {
    bytes,
    size: bytes.byteLength,
    name: "index.html",
    previewKind: "text",
    mimeType: "text/html",
  };

  it("accepts either form of the HTML result", () => {
    for (const input of [response, { ...response, pageUrl }]) {
      expect(decodeFilePreview(input)).toEqual(input);
    }
  });

  it("rejects malformed, privileged and non-preview URL values", () => {
    const invalid = {
      filesystem: "file:///etc/hosts",
      executable: "javascript:void(0)",
      web: "https://example.org/",
      renderer: "openbot-app://app/index.html",
      traversal: "openbot-visual://preview/../../index.html",
      query: `${pageUrl}?file=/index.html`,
      missing: null,
      numeric: 1,
    };
    for (const [caseName, value] of Object.entries(invalid)) {
      expect(() => decodeFilePreview({ ...response, pageUrl: value }), caseName).toThrow(
        "Invalid file preview response.",
      );
    }
  });

  it("gives a backdrop page only an isolated preview address, or null when the page store is full", () => {
    expect(decodeOptionalFilePreviewPageUrl(pageUrl)).toBe(pageUrl);
    expect(decodeOptionalFilePreviewPageUrl(null)).toBeNull();
    for (const address of ["openbot-app://app/index.html", `${pageUrl}#x`, "file:///private.html", undefined, 1]) {
      expect(() => decodeOptionalFilePreviewPageUrl(address)).toThrow("Invalid file preview page URL response.");
    }
  });
});

const task = {
  id: "task-1",
  agentId: "agent-1",
  threadId: "thread-1",
  origin: "user",
  title: "Thread",
  state: "running",
  outcome: null,
  hold: null,
  activeTurnId: "turn-1",
  progress: null,
  error: null,
  queuedMessages: [{ deliveryId: "delivery-1", text: "next", createdAt: "2026-11-04T18:00:00.000Z" }],
  createdAt: "2026-11-04T18:00:00.000Z",
  updatedAt: "2026-11-04T18:00:00.000Z",
  closedAt: null,
};
const queued = {
  id: "delivery-1",
  messageId: "message-1",
  recipientAgentId: "agent-1",
  sender: { kind: "user" },
  text: "next",
  attachments: [],
  replyToMessageId: null,
  status: "queued",
  position: 1,
  turnId: null,
  error: null,
  createdAt: "2026-11-04T18:00:00.000Z",
};

describe("side thread queue decoding", () => {
  it("accepts a task with or without the full queue of its thread", () => {
    expect(decodeAgentTask(task)).toEqual(task);
    expect(decodeAgentTask({ ...task, queue: [queued] })).toEqual({ ...task, queue: [queued] });
  });

  it("rejects a queue that is not a list of queued messages", () => {
    for (const queue of [null, queued, [{ ...queued, status: "waiting" }], [{ ...queued, text: 1 }]]) {
      expect(() => decodeAgentTask({ ...task, queue })).toThrow("Invalid task response.");
    }
  });
});

describe("thread read state decoding", () => {
  const read = { taskId: "pricing", unreadCount: 2, firstUnreadMessageId: "m1", throughMessageId: "m0" };

  it("keeps a list of read states", () => {
    expect(decodeAgentTaskReadStates([read])).toEqual([read]);
    expect(decodeAgentTaskReadStates([])).toEqual([]);
  });

  it("rejects a value that is not a list of read states", () => {
    for (const value of [null, read, [{ ...read, taskId: "" }], [{ ...read, unreadCount: "2" }]]) {
      expect(() => decodeAgentTaskReadStates(value)).toThrow("Invalid thread read states.");
    }
  });
});
