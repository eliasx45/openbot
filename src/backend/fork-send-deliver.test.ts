import { describe, expect, it } from "vitest";
import { forkSendDeliver, isSendDeliver } from "./fork-send-deliver";

describe("send_message deliver (fork #141)", () => {
  it("steers every send into the recipient's running turn by default, like a click on Steer", () => {
    expect(forkSendDeliver(undefined)).toBe("steer");
  });

  it("follows an explicit deliver", () => {
    expect(forkSendDeliver("queue")).toBe("queue");
    expect(forkSendDeliver("steer")).toBe("steer");
    expect(isSendDeliver("queue")).toBe(true);
    expect(isSendDeliver("later")).toBe(false);
  });
});
