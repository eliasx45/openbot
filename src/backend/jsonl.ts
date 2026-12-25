import { Transform } from "node:stream";
import { isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { perfCount } from "./perf-probe-hooks";
import { isRpcMessage, type RpcMessage } from "./protocol";

const MIB = 1024 * 1024;
const NEWLINE = 0x0a;

export const PROVIDER_LINE_LIMIT_BYTES = 256 * MIB;

export class LineTooLongError extends Error {
  constructor(provider: string) {
    super(sourceText("error.provider.messageTooLarge", { provider, limit: PROVIDER_LINE_LIMIT_BYTES / MIB }));
    this.name = "LineTooLongError";
  }
}

export function limitLineLength(overflow: () => Error, limitBytes = PROVIDER_LINE_LIMIT_BYTES): Transform {
  let lineBytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const first = chunk.indexOf(NEWLINE);
      const ended = first < 0 ? 0 : lineBytes + first;
      lineBytes = first < 0 ? lineBytes + chunk.length : chunk.length - chunk.lastIndexOf(NEWLINE) - 1;
      if (Math.max(ended, lineBytes) > limitBytes) callback(overflow());
      else callback(null, chunk);
    },
  });
}

export interface SkippedJsonLine {
  reason: "invalid-json" | "not-rpc";
  bytes: number;
}

export class LineSplitter {
  readonly #overflow: () => Error;
  readonly #limitBytes: number;
  #parts: Buffer[] = [];
  #held = 0;

  constructor(overflow: () => Error, limitBytes = PROVIDER_LINE_LIMIT_BYTES) {
    this.#overflow = overflow;
    this.#limitBytes = limitBytes;
  }

  *push(chunk: Buffer): Generator<Buffer, void> {
    let start = 0;
    for (let newline = chunk.indexOf(NEWLINE); newline >= 0; newline = chunk.indexOf(NEWLINE, start)) {
      const line = this.#take(chunk.subarray(start, newline));
      start = newline + 1;
      yield line;
    }
    if (start === chunk.length) return;
    this.#count(chunk.length - start);
    this.#parts.push(Buffer.from(chunk.subarray(start)));
  }

  end(): Buffer {
    return this.#take(Buffer.alloc(0));
  }

  #take(tail: Buffer): Buffer {
    this.#count(tail.length);
    const line = this.#parts.length ? Buffer.concat([...this.#parts, tail]) : tail;
    this.#clear();
    return line;
  }

  #count(bytes: number): void {
    this.#held += bytes;
    if (this.#held <= this.#limitBytes) return;
    this.#clear();
    throw this.#overflow();
  }

  #clear(): void {
    this.#parts = [];
    this.#held = 0;
  }
}

export class JsonLineDecoder {
  readonly #lines: LineSplitter;
  readonly #onSkipped: (line: SkippedJsonLine) => void;
  #overflowed = false;

  constructor(limitBytes = PROVIDER_LINE_LIMIT_BYTES, onSkipped: (line: SkippedJsonLine) => void = () => {}) {
    this.#onSkipped = onSkipped;
    this.#lines = new LineSplitter(() => {
      this.#overflowed = true;
      return new LineTooLongError("Codex");
    }, limitBytes);
  }

  push(chunk: Uint8Array | string): RpcMessage[] {
    if (this.#overflowed) throw new LineTooLongError("Codex");
    perfCount("jsonl.chunks");
    const bytes = isString(chunk)
      ? Buffer.from(chunk, "utf8")
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
    const messages: RpcMessage[] = [];
    for (const lineBytes of this.#lines.push(bytes)) {
      const line = lineBytes.toString("utf8").trim();
      const message = line ? this.#parseLine(line) : null;
      if (message) messages.push(message);
    }
    return messages;
  }

  end(chunk?: Uint8Array | string): RpcMessage[] {
    const messages = chunk ? this.push(chunk) : [];
    const trailing = this.#lines.end().toString("utf8").trim();
    const message = trailing ? this.#parseLine(trailing) : null;
    if (message) messages.push(message);
    return messages;
  }

  #parseLine(line: string): RpcMessage | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      perfCount("jsonl.skippedLines");
      this.#onSkipped({ reason: "invalid-json", bytes: line.length });
      return null;
    }
    if (!isRpcMessage(parsed)) {
      perfCount("jsonl.skippedLines");
      this.#onSkipped({ reason: "not-rpc", bytes: line.length });
      return null;
    }
    return parsed;
  }
}
