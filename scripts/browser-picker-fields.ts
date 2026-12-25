import { mkdir, writeFile } from "node:fs/promises";
import { type WebContents, webContents } from "electron";
import type { BrowserHost } from "../src/backend/browser-host";
import { runCauseEffect } from "../src/backend/effect-boundary";
import type { DynamicToolCallParams } from "../src/backend/protocol";
import { waitForPresentedFrame } from "./browser-smoke-frames";

interface Trial {
  name: string;
  field: string;
  text: string;
  value: string;
  error?: string;
  events?: string[];
  mode?: "append";
  submit?: true;
  submits?: number;
  atFocus?: true;
  next?: string;
  focused?: string;
}

const both = (value: string) => [`input:${value}`, `change:${value}`];
const field = (type: string, attributes = "") => `<input id="field" type="${type}" ${attributes}>`;
const filledDate = field("date", 'value="2024-01-15"');
const NOTHING_TYPED = "nothing was typed";

const TRIALS: Trial[] = [
  { name: "ISO date", field: field("date"), text: "2025-05-01", value: "2025-05-01", events: both("2025-05-01") },
  { name: "date over a date", field: filledDate, text: "2025-12-31", value: "2025-12-31", events: both("2025-12-31") },
  { name: "same date", field: filledDate, text: "2024-01-15", value: "2024-01-15" },
  { name: "appended date", field: filledDate, text: "2025-05-01", mode: "append", value: "2025-05-01" },
  { name: "local date", field: filledDate, text: "05/01/2025", value: "2024-01-15", error: "YYYY-MM-DD" },
  { name: "date that does not exist", field: filledDate, text: "2025-02-30", value: "2024-01-15", error: "YYYY-MM-DD" },
  { name: "cleared date", field: filledDate, text: "", value: "", events: both("") },
  { name: "nothing appended", field: filledDate, text: "", mode: "append", value: "2024-01-15" },
  { name: "time", field: field("time"), text: "14:30", value: "14:30" },
  { name: "12-hour time", field: field("time"), text: "02:30 PM", value: "", error: "HH:MM" },
  { name: "month", field: field("month"), text: "2025-05", value: "2025-05" },
  { name: "week", field: field("week"), text: "2025-W18", value: "2025-W18" },
  { name: "date and time", field: field("datetime-local"), text: "2025-05-01T14:30", value: "2025-05-01T14:30" },
  { name: "rewritten time", field: field("datetime-local"), text: "2025-05-01 14:30:00", value: "2025-05-01T14:30" },
  { name: "color", field: field("color"), text: "#FF0000", value: "#ff0000" },
  { name: "black", field: field("color", 'value="#ffffff"'), text: "#000000", value: "#000000" },
  { name: "unknown color", field: field("color", 'value="#ffffff"'), text: "nope", value: "#ffffff", error: "#RRGGBB" },
  { name: "range", field: field("range"), text: "42", value: "42" },
  { name: "range step from its value", field: field("range", 'value="25" step="10"'), text: "35", value: "35" },
  {
    name: "range off its step",
    field: field("range", 'value="25" step="10"'),
    text: "40",
    value: "25",
    error: "step 10",
  },
  { name: "range limit", field: field("range", 'max="10"'), text: "11", value: "5", error: "from 0 to 10, step 1" },
  {
    name: "read-only date",
    field: field("date", 'value="2024-01-15" readonly'),
    text: "2025-05-01",
    value: "2024-01-15",
    error: "read-only",
  },
  {
    name: "disabled date",
    field: field("date", 'value="2024-01-15" disabled'),
    text: "2025-05-01",
    value: "2024-01-15",
    error: NOTHING_TYPED,
  },
  {
    name: "date that the page puts back",
    field: field("date", `oninput="this.value = '2024-01-15'"`),
    text: "2025-05-01",
    value: "2024-01-15",
    error: "The page changed the value",
  },
  {
    name: "text that turns into a date",
    field: field("text", `onfocus="this.type = 'date'"`),
    text: "2025-05-01",
    value: "2025-05-01",
  },
  { name: "submitted date", field: field("date"), text: "2025-05-01", value: "2025-05-01", submit: true, submits: 1 },
  {
    name: "refused date is not submitted",
    field: field("date"),
    text: "05/01/2025",
    value: "",
    submit: true,
    submits: 0,
    error: "YYYY-MM-DD",
  },
  { name: "date at focus", field: field("date"), text: "2025-05-01", value: "2025-05-01", atFocus: true },
  {
    name: "wrong date at focus",
    field: field("month"),
    text: "2025-05-01",
    value: "",
    atFocus: true,
    error: "YYYY-MM",
  },
  {
    name: "submitted date at focus",
    field: field("date"),
    text: "2025-05-01",
    value: "2025-05-01",
    atFocus: true,
    submit: true,
    submits: 1,
  },
  {
    name: "date and Enter at focus",
    field: field("date"),
    text: "2025-05-01\n",
    value: "2025-05-01",
    atFocus: true,
    submits: 1,
  },
  {
    name: "date, Tab and text at focus",
    field: `${field("date")}<input id="next">`,
    text: "2025-05-01\tAda",
    value: "2025-05-01",
    next: "Ada",
    atFocus: true,
  },
  {
    name: "two times with Tab at focus",
    field: `${field("datetime-local", 'step="1"')}<input id="next" type="datetime-local">`,
    text: "2025-05-01T14:30:05\t",
    value: "2025-05-01T14:30:05",
    next: "",
    atFocus: true,
    focused: "next",
  },
  {
    name: "two dates at focus",
    field: `${field("date")}<input id="next" type="date">`,
    text: "2025-05-01\t2025-06-01",
    value: "2025-05-01",
    next: "2025-06-01",
    atFocus: true,
  },
  {
    name: "text, date and Enter at focus",
    field: `${field("text")}<input id="next" type="date">`,
    text: "Ada\t2025-05-01\n",
    value: "Ada",
    next: "2025-05-01",
    atFocus: true,
    submits: 1,
  },
  { name: "date text at focus", field: field("text"), text: "2025-05-01", value: "2025-05-01", atFocus: true },
  { name: "date text", field: field("text"), text: "2025-05-01", value: "2025-05-01" },
  { name: "number", field: field("number"), text: "42", value: "42" },
];

export async function runPickerFieldScenario(browser: BrowserHost, origin: string): Promise<void> {
  const url = `${origin}/frame?picker-fields`;
  const tab = await runCauseEffect(browser.open(url, "smoke-thread", "smoke-bot"));
  try {
    const contents = webContents.getAllWebContents().find((item) => item.getURL() === url);
    if (!contents) throw new Error("Missing picker field fixture.");
    await waitForPresentedFrame(contents);
    const report: (Outcome & { name: string })[] = [];
    const failed: string[] = [];
    for (const trial of TRIALS) {
      const outcome = await runTrial(browser, tab.id, contents, trial);
      report.push({ name: trial.name, ...outcome });
      if (!passes(trial, outcome)) failed.push(`${trial.name}: ${JSON.stringify(outcome)}`);
    }
    await mkdir(".openbot-build", { recursive: true });
    await writeFile(".openbot-build/browser-picker-fields.json", JSON.stringify(report, null, 2));
    if (failed.length > 0) throw new Error(`Typing in picker fields failed.\n${failed.join("\n")}`);
    process.stdout.write(`BrowserHost: typing in date, time, color and range fields passed (${TRIALS.length}).\n`);
  } finally {
    await runCauseEffect(browser.close(tab.id));
  }
}

interface Outcome {
  success: boolean;
  text: string;
  value: string;
  events: string[];
  submits: number;
  next?: string;
  focused: string;
}

function passes(trial: Trial, outcome: Outcome): boolean {
  return (
    outcome.success === (trial.error === undefined) &&
    outcome.text.includes(trial.error ?? "") &&
    outcome.value === trial.value &&
    (!trial.events || JSON.stringify(outcome.events) === JSON.stringify(trial.events)) &&
    outcome.submits === (trial.submits ?? 0) &&
    outcome.next === trial.next &&
    (trial.focused === undefined || outcome.focused === trial.focused)
  );
}

async function runTrial(browser: BrowserHost, tabId: string, contents: WebContents, trial: Trial): Promise<Outcome> {
  await contents.executeJavaScript(
    `(() => {
      const form = document.createElement('form');
      window.pickerEvents = [];
      window.pickerSubmits = 0;
      form.onsubmit = (event) => { event.preventDefault(); window.pickerSubmits += 1; };
      for (const type of ['input', 'change'])
        form.addEventListener(type, (event) => window.pickerEvents.push(type + ':' + event.target.value), true);
      form.innerHTML = ${JSON.stringify(`${trial.field}<button>Send</button>`)};
      document.body.replaceChildren(form);
      if (${trial.atFocus === true}) form.elements[0].focus();
      return true;
    })()`,
    true,
  );
  const params: DynamicToolCallParams = {
    namespace: "openbot_browser",
    tool: "type",
    threadId: "smoke-thread",
    ownerAgentId: "smoke-bot",
    turnId: "smoke-turn",
    callId: `picker-${crypto.randomUUID()}`,
    arguments: {
      tabId,
      text: trial.text,
      ...(trial.atFocus ? {} : { target: { kind: "css", selector: "#field" }, mode: trial.mode ?? "replace" }),
      ...(trial.submit ? { submit: true } : {}),
    },
  };
  const result = await runCauseEffect(browser.handleDynamicTool(params));
  const page = await contents.executeJavaScript(
    "({ value: document.querySelector('#field').value, events: window.pickerEvents, submits: window.pickerSubmits, next: document.querySelector('#next')?.value, focused: document.activeElement.id })",
    true,
  );
  const text = result.success
    ? ""
    : result.contentItems.map((item) => (item.type === "inputText" ? item.text : "")).join(" ");
  return { success: result.success, text, ...page };
}
