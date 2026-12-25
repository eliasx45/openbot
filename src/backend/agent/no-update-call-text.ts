import { isRecord } from "../protocol";

const TOOL = "(?:mcp__openbot__|openbot[._])?routine_no_update";
const TOOL_NAME = new RegExp(`^${TOOL}$`, "u");
const SCRIPT_CALL = new RegExp(
  String.raw`^(?:return\s+)?(?:await\s+)?(?:tools\.)?${TOOL}\(\s*(?:\{\s*\}\s*)?\)\s*;?$`,
  "u",
);
const EXECUTE_CALL =
  /^(?:await\s+)?(?:tools\.)?execute\(\s*\{\s*["']?code["']?\s*:\s*(["'`])([\s\S]*)\1\s*,?\s*\}\s*\)\s*;?$/u;
const CODE_FENCE = /^(`{3,}|~{3,})[\w-]*[ \t]*\n([\s\S]*?)\n?[ \t]*\1$/u;
const CALL_TAG =
  /<\/?(?:tool_calls?|function_calls?|function|invoke|parameter|arg_key|arg_value|execute)(?:=([\w.-]+)|\s+name="([\w.-]+)")?\s*>/gu;
const EXECUTE_INPUT = /^execute\s+(?:code\s+)?/u;
const COMPACTED_CALL = /^\[Assistant tool call\]:[ \t]*/u;
const MAX_LENGTH = 400;
const MAX_LAYERS = 3;

const FENCE_START = /^(?:`+|~+)[\w-]*/u;
const CUT_TAG = /<\/?[a-z_]*(?:=[\w.-]*|\s+[a-z]*(?:="?[\w.-]*"?)?)?\s*$/u;
const SPACING = /[\s"'`~]+/gu;
const CLOSING_PART = /^[)\]};,]*$/u;
const TOOL_NAMES = ["", "openbot.", "openbot_", "mcp__openbot__"].map((prefix) => `${prefix}routine_no_update`);
const JSON_CALLS = ["name", "function"].flatMap((name) =>
  ["arguments", "parameters"].map((input) => (tool: string) => `{${name}:${tool},${input}:{`),
);
const SCRIPT_STARTS = joined(["", "return"], ["", "await"], ["", "tools."], TOOL_NAMES);
const EXECUTE_STARTS = joined(["", "await"], ["", "tools."], ["execute({code:"]);
const CALL_STARTS = [
  ...joined(
    ["", ...EXECUTE_STARTS, "{code:", ...JSON_CALLS.map((call) => `${call("execute")}code:`), "execute", "executecode"],
    SCRIPT_STARTS.map((script) => `${script}({})`),
  ),
  ...JSON_CALLS.flatMap((call) => TOOL_NAMES.map((tool) => `${call(tool)}}}`)),
];

function joined(...parts: readonly (readonly string[])[]): string[] {
  return parts.reduce<string[]>((starts, part) => starts.flatMap((start) => part.map((next) => start + next)), [""]);
}

export function isNoUpdateCallText(text: string): boolean {
  const answer = text.trim();
  return answer.length <= MAX_LENGTH && isCall(answer.replace(COMPACTED_CALL, ""), MAX_LAYERS);
}

export function mayBecomeNoUpdateCallText(text: string): boolean {
  const answer = text.trim();
  if (answer.length > MAX_LENGTH) return false;
  const written = withoutTags(answer.replace(FENCE_START, "")).replace(CUT_TAG, "").replace(SPACING, "");
  return CALL_STARTS.some(
    (call) => call.startsWith(written) || (written.startsWith(call) && CLOSING_PART.test(written.slice(call.length))),
  );
}

function withoutTags(text: string): string {
  return text.replace(CALL_TAG, (_tag, value?: string, name?: string) => ` ${value ?? name ?? ""} `);
}

function isCall(text: string, layers: number): boolean {
  const body = text.trim();
  if (SCRIPT_CALL.test(body)) return true;
  if (layers === 0) return false;
  const inner = CODE_FENCE.exec(body)?.[2] ?? EXECUTE_CALL.exec(body)?.[2];
  if (inner !== undefined) return isCall(inner, layers - 1);
  if (body.startsWith("{")) return isJsonCall(body, layers - 1);
  if (!body.startsWith("<")) return false;
  const input = withoutTags(body).trim();
  return input !== body && (TOOL_NAME.test(input) || isCall(input.replace(EXECUTE_INPUT, ""), layers - 1));
}

function isJsonCall(body: string, layers: number): boolean {
  const call = jsonRecord(body);
  if (!call) return false;
  const keys = Object.keys(call);
  if (keys.length === 1) return typeof call.code === "string" && isCall(call.code, layers);
  const name = call.name ?? call.function;
  const given = call.arguments ?? call.parameters;
  const input = typeof given === "string" ? jsonRecord(given) : given;
  if (keys.length !== 2 || typeof name !== "string" || !isRecord(input)) return false;
  const inputs = Object.keys(input).length;
  if (TOOL_NAME.test(name)) return inputs === 0;
  return name === "execute" && inputs === 1 && typeof input.code === "string" && isCall(input.code, layers);
}

function jsonRecord(text: string) {
  try {
    const value = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}
