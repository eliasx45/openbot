import { expect, it, vi } from "vitest";
import { JsonLineDecoder } from "./jsonl";

it("skips a line that is not JSON-RPC and keeps the next messages", () => {
  const skipped = vi.fn();
  const decoder = new JsonLineDecoder(undefined, skipped);
  const messages = decoder.push(
    [
      '{"jsonrpc":"2.0","method":"turn/started","params":{}}',
      "warning: a stray log line",
      '{"not":"rpc"}',
      '{"jsonrpc":"2.0","method":"turn/completed","params":{}}',
      "",
    ].join("\n"),
  );
  expect(messages.map((message) => ("method" in message ? message.method : null))).toEqual([
    "turn/started",
    "turn/completed",
  ]);
  expect(skipped.mock.calls.map(([line]) => line.reason)).toEqual(["invalid-json", "not-rpc"]);
});
