import { describe, expect, it } from "vitest";
import { forkSendDeliver, isSendDeliver } from "./fork-send-deliver";

const base = { deliver: undefined, expectsReply: undefined, replyTo: null, status: null } as const;

describe("send_message deliver (fork #141)", () => {
  it("steers a request into the recipient's running turn by default", () => {
    expect(forkSendDeliver(base)).toBe("steer");
    expect(forkSendDeliver({ ...base, expectsReply: true })).toBe("steer");
  });

  it("queues information and status pings by default", () => {
    expect(forkSendDeliver({ ...base, expectsReply: false })).toBe("queue");
    expect(forkSendDeliver({ ...base, expectsReply: false, replyTo: "m-1", status: "progress" })).toBe("queue");
  });

  it("still steers the answer to a request, which its sender waits for", () => {
    expect(forkSendDeliver({ ...base, expectsReply: false, replyTo: "m-1" })).toBe("steer");
    expect(forkSendDeliver({ ...base, expectsReply: false, replyTo: "m-1", status: "done" })).toBe("steer");
  });

  it("follows an explicit deliver", () => {
    expect(forkSendDeliver({ ...base, deliver: "queue", expectsReply: true })).toBe("queue");
    expect(forkSendDeliver({ ...base, deliver: "steer", expectsReply: false })).toBe("steer");
    expect(isSendDeliver("queue")).toBe(true);
    expect(isSendDeliver("later")).toBe(false);
  });
});
