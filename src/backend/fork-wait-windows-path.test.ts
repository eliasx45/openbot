import { describe, expect, it } from "vitest";
import { isAbsoluteWaitPath } from "./agent-waits/fork-wait-conditions";

describe("wait_until file paths (fork #190)", () => {
  it("takes absolute POSIX and Windows paths", () => {
    expect(isAbsoluteWaitPath("/Users/elias/done.json")).toBe(true);
    expect(isAbsoluteWaitPath("C:\\Users\\USER\\done.json")).toBe(true);
    expect(isAbsoluteWaitPath("C:/Users/USER/done.json")).toBe(true);
    expect(isAbsoluteWaitPath("\\\\server\\share\\done.json")).toBe(true);
  });
  it("refuses relative paths", () => {
    expect(isAbsoluteWaitPath("done.json")).toBe(false);
    expect(isAbsoluteWaitPath("jobs\\done.json")).toBe(false);
    expect(isAbsoluteWaitPath("C:done.json")).toBe(false);
  });
});
