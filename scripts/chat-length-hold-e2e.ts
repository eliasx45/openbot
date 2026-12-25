import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { updateStoryArgs } from "./storybook-args";

const out = resolve(import.meta.dirname, "../.openbot-build/chat-length-hold-e2e");
const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(`--${name}=`.length);
const storybook = option("storybook");
assert.ok(storybook, "Pass --storybook=<url> with the URL that bun run storybook:static reports.");
const CHAT = "conversation-conversation--thinking";
const THREAD = "conversation-agent-thread-steps--steps-become-answer";
const THREAD_QUESTION = "conversation-conversation--question-in-thread";
const ROOM_LIMIT = 240;
const CHAT_AREA = ".conversation-scroll";
const THREAD_AREA = ".agent-thread-scroll";
const FRAME_WAIT_MS = 700;
const CARD_WAIT_MS = 1_200;

const paragraph =
  "The release plan names an owner for each step, and the owner writes the date and the open risks in the shared list before the review starts.";
const paragraphs = (count: number) => Array.from({ length: count }, () => paragraph).join("\n\n");
const chatHistory = (length: number) => [
  ...Array.from({ length }, (_, index) => ({
    id: `history-${index}`,
    author: index % 2 === 0 ? "you" : "agent",
    kind: "text",
    time: "10:00",
    body: index % 2 === 0 ? `Question ${index}` : paragraphs(3),
  })),
  { id: "ask", author: "you", kind: "text", time: "10:01", body: "Check the plan and tell me the risks." },
];
const history = chatHistory(30);
const longHistory = chatHistory(160);

interface Frame {
  steps: number;
  notes: string[];
  answer: string | null;
}
const working = (steps: number, notes: string[] = []): Frame => ({ steps, notes, answer: null });
const answered = (steps: number, answer: string, notes: string[] = []): Frame => ({ steps, notes, answer });
const TURN: Frame[] = [
  working(2),
  working(12),
  answered(12, paragraph),
  working(13, [paragraph]),
  answered(13, paragraph, [paragraph]),
  working(14, [paragraph, paragraph]),
  answered(14, paragraphs(3), [paragraph, paragraph]),
];

function chatMessages(turn: string, frame: Frame, loaded = history) {
  const steps = Array.from({ length: frame.steps }, (_, index) => `Reading part ${index + 1}`);
  const thinking = {
    id: `thinking:${turn}`,
    turnId: turn,
    author: "agent",
    kind: "thinking",
    itemType: "commentary",
    time: "10:01",
    body: "",
    items: [...steps, ...frame.notes],
    itemIds: [
      ...steps.map((_, index) => `rs_${index}`),
      ...frame.notes.map((_, index) => `${turn}:narration:${index}`),
    ],
    streaming: frame.answer === null,
  };
  return [...loaded, thinking, ...answerMessages(turn, frame)];
}
function answerMessages(turn: string, frame: Frame) {
  if (frame.answer === null) return [];
  const id = `${turn}:assistant`;
  return [{ id, turnId: turn, author: "agent", kind: "text", time: "10:02", body: frame.answer, streaming: true }];
}

interface Sample {
  top: number | null;
  below: number;
  room: number;
}
interface Recorder {
  samples: Sample[];
  stop(): void;
}
declare global {
  interface Window {
    __chatRecorder?: Recorder;
  }
}

function record(page: Page, anchor: string, area = CHAT_AREA): Promise<void> {
  return page.evaluate(
    ({ anchorId, area }) => {
      const scroll = document.querySelector<HTMLElement>(area);
      if (!scroll) throw new Error("The conversation is missing.");
      window.__chatRecorder?.stop();
      const clock = document.createElement("div");
      clock.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none";
      document.body.append(clock);
      const samples: Sample[] = [];
      const observer = new ResizeObserver(() => {
        const row = scroll.querySelector<HTMLElement>(`[data-chat-search-message="${anchorId}"], #${anchorId}`);
        const tail =
          scroll.querySelector<HTMLElement>(".agent-activity-slot") ??
          scroll.querySelector<HTMLElement>(".virtual-chat-list-static");
        samples.push({
          top: row ? Math.round(row.getBoundingClientRect().top) : null,
          below: Math.round(scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop),
          room: Number.parseInt(tail?.style.marginBottom ?? "", 10) || 0,
        });
      });
      observer.observe(clock);
      let frame = 0;
      const tick = () => {
        clock.style.width = clock.style.width === "1px" ? "2px" : "1px";
        frame = requestAnimationFrame(tick);
      };
      tick();
      window.__chatRecorder = {
        samples,
        stop() {
          cancelAnimationFrame(frame);
          observer.disconnect();
          clock.remove();
        },
      };
    },
    { anchorId: anchor, area },
  );
}
async function latestSample(page: Page): Promise<Sample> {
  const sample = await page.evaluate(() => window.__chatRecorder?.samples.at(-1));
  assert.ok(sample, "No frames were recorded.");
  return sample;
}
async function recorded(page: Page): Promise<Sample[]> {
  const samples = await page.evaluate(() => {
    window.__chatRecorder?.stop();
    return window.__chatRecorder?.samples ?? [];
  });
  report.frames.push(samples.map(({ top, below, room }) => `${top}/${below}/${room}`).join(" "));
  return samples;
}
function movedDown(samples: Sample[]): number {
  let total = 0;
  samples.forEach((sample, index) => {
    const previous = samples[index - 1]?.top;
    if (sample.top !== null && previous !== null && previous !== undefined) total += Math.max(0, sample.top - previous);
  });
  return total;
}
const last = (samples: Sample[]): Sample => {
  const sample = samples.at(-1);
  assert.ok(sample, "No frames were recorded.");
  return sample;
};

interface Check {
  name: string;
  passed: boolean;
  details: string;
}
const report: { passed: boolean; checks: Check[]; frames: string[] } = { passed: false, checks: [], frames: [] };
function check<Details>(name: string, passed: boolean, details: Details): void {
  const result = { name, passed, details: JSON.stringify(details) };
  report.checks.push(result);
  process.stdout.write(`${passed ? "PASS" : "FAIL"} ${name} ${result.details}
`);
}

async function openStory(page: Page, story: string, area = CHAT_AREA): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("openbot:show-agent-steps", "true"));
  await page.goto(`${storybook}/iframe.html?id=${story}&viewMode=story`, { waitUntil: "domcontentloaded" });
  await page.locator(area).waitFor();
}

async function scrollToLatest(page: Page, area = CHAT_AREA): Promise<void> {
  const scroll = page.locator(area);
  await scroll.hover();
  do {
    await page.mouse.wheel(0, 20_000);
    await page.waitForTimeout(FRAME_WAIT_MS);
  } while (await scroll.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop > 1));
}

async function waitForSlide(page: Page): Promise<void> {
  const scroll = page.locator(".conversation-scroll");
  const deadline = Date.now() + 5_000;
  while (
    Date.now() < deadline &&
    (await scroll.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop > 1))
  )
    await page.waitForTimeout(100);
}

async function checkChat(page: Page, style: "classic" | "natural"): Promise<void> {
  await openStory(page, CHAT);
  const set = <Args>(args: Args) => updateStoryArgs(page, CHAT, args);
  const show = async (turn: string, frame: Frame, loaded = history) => {
    await set({ activeTurnId: turn, messages: chatMessages(turn, frame, loaded) });
    const slot = page.locator(".agent-activity-slot");
    if (frame.answer === null) await slot.getByText(`Reading part ${frame.steps}`, { exact: true }).first().waitFor();
    else if (style === "classic") await slot.locator(".agent-activity-steps").waitFor({ state: "detached" });
    await page.waitForTimeout(FRAME_WAIT_MS);
  };
  const start = async (turn: string, frame: Frame, loaded = history) => {
    const ask = page.locator('[data-chat-search-message="ask"]');
    do {
      await set({ activeTurnId: null, responseStyle: style, messages: loaded, unreadCount: 0 });
      await page.waitForTimeout(FRAME_WAIT_MS);
    } while ((await ask.count()) === 0);
    await scrollToLatest(page);
    await show(turn, frame, loaded);
  };

  let samples: Sample[] = [];
  for (const loaded of [longHistory, history]) {
    const turn = `${style}-${loaded.length}`;
    await start(turn, working(2), loaded);
    await record(page, "ask");
    for (const frame of TURN) await show(turn, frame, loaded);
    samples = await recorded(page);
    check(
      `${style}, ${loaded.length} messages: the text stays while steps and answers replace each other`,
      movedDown(samples) <= 1,
      { movedDown: movedDown(samples), frames: samples.length },
    );
  }

  if (style === "natural") return;
  await start("hide", working(12));
  await record(page, "ask");
  await page.getByRole("button", { name: "Hide steps", exact: true }).last().click();
  await page.waitForTimeout(FRAME_WAIT_MS);
  samples = await recorded(page);
  check("Hide steps leaves no empty room", last(samples).room === 0 && last(samples).below <= 1, last(samples));

  await start("reader", working(12));
  await page.mouse.wheel(0, -600);
  await page.waitForTimeout(FRAME_WAIT_MS);
  await record(page, "history-29");
  for (const frame of TURN.slice(1)) await show("reader", frame);
  samples = await recorded(page);
  const tops = new Set(samples.map(({ top }) => top));
  check("A reader who scrolled up keeps the place", tops.size === 1 && !tops.has(null), { tops: [...tops] });

  await start("long", working(12));
  await show("long", answered(12, paragraphs(14)));
  await scrollToLatest(page);
  await record(page, "ask");
  await show("long", working(13, [paragraphs(14)]));
  samples = await recorded(page);
  const status = await page.locator(".agent-activity-label").last().boundingBox();
  const visible = status !== null && status.y > 0 && status.y < 820;
  check("The status stays on screen when a long text becomes a step", visible && last(samples).room <= ROOM_LIMIT, {
    statusTop: status?.y,
    room: last(samples).room,
  });

  await start("end", working(12));
  await show("end", answered(12, paragraph));
  await show("end", working(13, [paragraph]));
  await record(page, "ask");
  await set({ activeTurnId: null });
  await page.waitForTimeout(2_000);
  samples = await recorded(page);
  const steps = samples.map((sample, index) =>
    Math.abs((sample.top ?? 0) - (samples[index - 1]?.top ?? sample.top ?? 0)),
  );
  check(
    "The room closes after the turn",
    (samples[0]?.room ?? 0) > 0 && last(samples).room === 0 && last(samples).below <= 1,
    {
      before: samples[0],
      after: last(samples),
      largestStep: Math.max(...steps),
    },
  );
}

const question = {
  id: "scope",
  header: "Scope",
  question: "What should the next update focus on?",
  isSecret: false,
  options: ["Launch", "Research"].map((label) => ({ label, description: `Focus on ${label.toLowerCase()}.` })),
};
const confirm = {
  type: "confirm",
  title: "Approve the epic before I open it?",
  preview: [
    "| Issue | Delivery |",
    "| --- | --- |",
    ...Array.from({ length: 12 }, (_, i) => `| #${i} | Step ${i} |`),
  ].join("\n"),
  actions: [{ id: "open", label: "Open the epic", style: "primary" }],
};
const holdConfirm = {
  ...confirm,
  actions: [{ id: "open", label: "Open the epic", style: "danger" }],
  confirmHold: 800,
};

const turn = "cards";
async function openCardChat(page: Page) {
  await openStory(page, CHAT);
  const set = <Args>(args: Args) => updateStoryArgs(page, CHAT, { activeTurnId: turn, unreadCount: 0, ...args });
  const reply = answerMessages(turn, answered(0, paragraph));
  const open = async <Block>(requestId: string, spec?: Block) => {
    do {
      await set({ activeTurnId: null, messages: history, prompt: undefined, promptUiBlock: undefined });
      await page.waitForTimeout(CARD_WAIT_MS);
    } while ((await page.locator('[data-chat-search-message="ask"]').count()) === 0);
    await scrollToLatest(page);
    const prompt = {
      type: "prompt",
      requestId,
      agentId: "chief",
      threadId: "thread-chief",
      turnId: turn,
      questions: [question],
    };
    const promptUiBlock = spec && { version: 1, blockId: requestId, spec, state: { status: "pending" } };
    await set({ messages: [...history, ...reply], prompt, promptUiBlock });
    await page.waitForTimeout(CARD_WAIT_MS);
    await scrollToLatest(page);
  };
  const cardHeight = () =>
    page
      .locator(".conversation-live :is(.ui-block-card, .question-prompt-bubble)")
      .evaluate((card) => card.clientHeight);
  const statusVisible = async () => {
    const status = await page.locator(".agent-activity-label").last().boundingBox();
    return status !== null && status.y > 0 && status.y < 820;
  };
  return { set, reply, open, cardHeight, statusVisible };
}

async function checkCards(page: Page): Promise<void> {
  const { set, reply, open, cardHeight, statusVisible } = await openCardChat(page);
  await open("question");
  await record(page, "ask");
  await page.locator('input[type="radio"][value="Launch"]').click();
  await page.waitForTimeout(CARD_WAIT_MS);
  let samples = await recorded(page);
  check("An answered question card keeps the text in place", movedDown(samples) <= 1 && last(samples).room > 0, {
    movedDown: movedDown(samples),
    after: last(samples),
  });
  await record(page, "ask");
  await set({ activeTurnId: null, messages: [...history, ...reply], prompt: undefined });
  await page.waitForTimeout(2_000);
  samples = await recorded(page);
  check("The room of an answered card closes after the turn", last(samples).room === 0 && last(samples).below <= 1, {
    after: last(samples),
  });

  for (const [name, spec, press] of [
    ["clicked", confirm, 0],
    ["held", holdConfirm, 3_000],
  ] as const) {
    await open(name, spec);
    const before = await cardHeight();
    await record(page, "ask");
    const button = page.getByRole("button", { name: "Open the epic", exact: true });
    await button.click({ delay: press });
    await page.waitForTimeout(CARD_WAIT_MS);
    const lost = before - (await cardHeight());
    samples = await recorded(page);
    const expected = Math.max(0, lost - ROOM_LIMIT);
    check(
      `A large confirm card (${name}) moves the text only by the height over the limit`,
      lost > ROOM_LIMIT &&
        Math.abs(movedDown(samples) - expected) <= 16 &&
        last(samples).room === ROOM_LIMIT &&
        (await statusVisible()),
      { lost, movedDown: movedDown(samples), after: last(samples) },
    );
  }

  await open("preview", confirm);
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  await page.waitForTimeout(CARD_WAIT_MS);
  await scrollToLatest(page);
  await record(page, "ask");
  await page.getByRole("button", { name: "Show less", exact: true }).click();
  await page.waitForTimeout(CARD_WAIT_MS);
  samples = await recorded(page);
  check("A smaller preview in an open card leaves no empty room", last(samples).room === 0, last(samples));
}

const smallConfirm = { ...confirm, preview: "One short sentence." };
const LATE_RECORDS = [
  ["small", smallConfirm, false, 0],
  ["large", confirm, false, 0],
  ["large, after a plain form", confirm, true, 0],
  ["large, held, after a plain form", holdConfirm, true, 1_100],
] as const;

async function checkLateRecord(
  page: Page,
  [name, spec, opensPlain, press]: (typeof LATE_RECORDS)[number],
): Promise<void> {
  const { set, open, cardHeight, statusVisible } = await openCardChat(page);
  const requestId = `late ${name}`;
  const narration = {
    id: `thinking:${turn}`,
    turnId: turn,
    author: "agent",
    kind: "thinking",
    itemType: "commentary",
    time: "10:01",
    body: "",
    items: [paragraphs(2)],
    itemIds: [`${turn}:narration:0`],
    itemCreatedAt: ["2026-08-19T10:01:00.000Z"],
    streaming: true,
  };
  const waiting = [...history, narration];
  const plain = { ...question, question: `${confirm.title}\n\n${paragraphs(6)}` };
  const prompt = {
    type: "prompt",
    requestId,
    agentId: "chief",
    threadId: "thread-chief",
    turnId: turn,
    questions: [plain],
  };
  const promptUiBlock = { version: 1, blockId: requestId, spec, state: { status: "pending" } };
  await open(requestId, spec);
  await set({ activeTurnId: null, messages: history, prompt: undefined, promptUiBlock: undefined });
  await page.waitForTimeout(2_000);
  if (opensPlain) {
    await set({ messages: waiting, prompt, promptUiBlock: undefined });
    await page.waitForTimeout(CARD_WAIT_MS);
  }
  await set({ messages: waiting, prompt, promptUiBlock });
  await page.waitForTimeout(CARD_WAIT_MS);
  await scrollToLatest(page);
  const roomBefore = await page
    .locator(".agent-activity-slot")
    .evaluate((slot) => Number.parseInt(slot instanceof HTMLElement ? slot.style.marginBottom : "", 10) || 0);
  const before = await cardHeight();
  await record(page, "ask");
  await page.getByRole("button", { name: "Open the epic", exact: true }).click({ delay: press });
  await page.waitForTimeout(150);
  const lost = before - (await cardHeight());
  await set({ messages: waiting, prompt: undefined, promptUiBlock: undefined });
  await page.waitForTimeout(700);
  const answeredRecord = {
    id: `question-prompt:${turn}:${requestId}`,
    turnId: turn,
    author: "agent",
    body: "",
    time: "10:02",
    createdAt: "2026-08-19T10:02:00.000Z",
    kind: "question",
    itemType: "question_prompt",
    questionPrompt: { requestId, questions: [plain], resolution: { status: "answered", responses: {} } },
    uiBlock: { ...promptUiBlock, state: { status: "answered", response: { actionId: "open" }, outcome: "Open" } },
  };
  await set({ messages: [...waiting, answeredRecord] });
  await page.waitForTimeout(800);
  const beforeNote = await latestSample(page);
  const rowsHeight = () => page.locator(CHAT_AREA).evaluate((element) => element.scrollHeight);
  const rowsBefore = (await rowsHeight()) - beforeNote.room;
  const note = {
    ...answerMessages(turn, answered(0, "Done."))[0],
    id: `${turn}:note`,
    streaming: false,
    createdAt: "2026-08-19T10:03:00.000Z",
  };
  await set({ messages: [...waiting, answeredRecord, note] });
  await page.waitForTimeout(5_000);
  const samples = await recorded(page);
  const afterNote = last(samples);
  const noteHeight = (await rowsHeight()) - afterNote.room - rowsBefore;
  const expectedMove = Math.max(0, noteHeight - beforeNote.room);
  check(
    `New text after an answered card (${name}) uses the room before it moves the chat`,
    noteHeight > 0 &&
      Math.abs(afterNote.room - Math.max(0, beforeNote.room - noteHeight)) <= 1 &&
      Math.abs((beforeNote.top ?? Number.NaN) - (afterNote.top ?? Number.NaN) - expectedMove) <= 1,
    { noteHeight, expectedMove, beforeNote, afterNote },
  );
  check(
    `A late record of an answered card (${name}) moves the text only by the height over the limit`,
    movedDown(samples) <= Math.max(0, lost - ROOM_LIMIT) + 1 &&
      last(samples).top !== null &&
      beforeNote.room > 0 &&
      opensPlain === roomBefore > 0 &&
      (await statusVisible()),
    { lost, roomBefore, movedDown: movedDown(samples), after: last(samples) },
  );
}

async function checkPages(page: Page): Promise<void> {
  await openStory(page, CHAT);
  const slot = page.locator(".agent-activity-slot");
  const show = async (loaded: typeof history, steps: number) => {
    const turn = "page";
    await updateStoryArgs(page, CHAT, {
      activeTurnId: turn,
      responseStyle: "classic",
      messages: [...loaded, ...chatMessages(turn, working(steps)).slice(history.length)],
      unreadCount: 0,
    });
    await slot.getByText(`Reading part ${steps}`, { exact: true }).first().waitFor();
    await page.waitForTimeout(FRAME_WAIT_MS);
  };
  await show(history, 12);
  await scrollToLatest(page);
  await page.waitForTimeout(FRAME_WAIT_MS);
  await record(page, "ask");
  await show(history.slice(-9), 13);
  await waitForSlide(page);
  let samples = await recorded(page);
  check("A shorter page of messages leaves no empty room", last(samples).room === 0 && last(samples).below <= 1, {
    after: last(samples),
  });

  await page.setViewportSize({ width: 480, height: 820 });
  await show(longHistory, 12);
  await scrollToLatest(page);
  await page.waitForTimeout(FRAME_WAIT_MS);
  await record(page, "ask");
  for (const width of [600, 780, 940, 1100]) {
    await page.setViewportSize({ width, height: 820 });
    await page.waitForTimeout(FRAME_WAIT_MS);
  }
  await page.waitForTimeout(FRAME_WAIT_MS);
  samples = await recorded(page);
  check(
    "A wider window leaves no empty room in a long chat",
    samples.every(({ room }) => room === 0),
    {
      largestRoom: Math.max(...samples.map(({ room }) => room)),
      after: last(samples),
    },
  );
}

async function checkThread(page: Page): Promise<void> {
  await openStory(page, THREAD);
  const set = (frame: Frame) =>
    updateStoryArgs(page, THREAD, {
      messages: [...history, ...answerMessages("thread", frame)],
      steps: [
        ...Array.from({ length: frame.steps }, (_, index) => ({
          id: `s-${index}`,
          kind: "thinking",
          text: `Reading part ${index + 1}`,
        })),
        ...frame.notes.map((text, index) => ({ id: `n-${index}`, kind: "thinking", text })),
      ],
      answerId: frame.answer === null ? null : "thread:assistant",
      running: true,
    });
  const steps = page.locator(".virtual-chat-row-activity .agent-activity-steps");
  do {
    await set(working(2));
    await page.waitForTimeout(FRAME_WAIT_MS);
  } while ((await page.locator('[data-chat-search-message="history-29"]').count()) === 0);
  await page.waitForTimeout(FRAME_WAIT_MS);
  await record(page, "ask");
  for (const frame of TURN) {
    await set(frame);
    await steps.waitFor({ state: frame.answer === null ? "attached" : "detached" });
    await page.waitForTimeout(FRAME_WAIT_MS);
  }
  const samples = await recorded(page);
  check("Side thread: the text stays while steps and answers replace each other", movedDown(samples) <= 1, {
    movedDown: movedDown(samples),
    frames: samples.length,
    seen: samples.some(({ top }) => top !== null),
  });

  const approval = {
    requestId: "thread-approval",
    agentId: "chief",
    threadId: "thread-steps",
    turnId: "thread-steps-turn",
    kind: "command",
    command: "bun run release:notes",
    cwd: null,
    reason: null,
    grantRoot: null,
    permissions: null,
  };
  await updateStoryArgs(page, THREAD, { running: false, steps: [], answerId: "thread:assistant" });
  await page.waitForTimeout(2_000);
  await updateStoryArgs(page, THREAD, { approval, running: true });
  await page.waitForTimeout(CARD_WAIT_MS);
  await scrollToLatest(page);
  await record(page, "ask");
  await page
    .locator('.ui-block-card[data-status="pending"]')
    .getByRole("button", { name: "Allow", exact: true })
    .click();
  await updateStoryArgs(page, THREAD, { approval: undefined });
  await page.waitForTimeout(CARD_WAIT_MS);
  const answeredSamples = await recorded(page);
  check(
    "Side thread: an answered approval card keeps the text in place",
    movedDown(answeredSamples) <= 1 && last(answeredSamples).room > 0 && last(answeredSamples).top !== null,
    { movedDown: movedDown(answeredSamples), after: last(answeredSamples) },
  );
}

async function checkThreadQuestion(page: Page): Promise<void> {
  await openStory(page, THREAD_QUESTION, THREAD_AREA);
  const turnId = "thread-turn";
  const message = <Fields>(id: string, author: string, text: string, fields: Fields) => ({
    id,
    turnId,
    author,
    text,
    status: "completed",
    createdAt: "2026-08-19T10:00:00.000Z",
    attachments: [],
    ...fields,
  });
  const loaded = Array.from({ length: 12 }, (_, index) =>
    index % 2 === 0
      ? message(`thread-${index}`, "user", `Question ${index}`, { turnId: `earlier-${index}` })
      : message(`thread-${index}`, "assistant", paragraphs(3), { turnId: `earlier-${index}` }),
  );
  const step = <Step>(detail: Step) =>
    page.evaluate((shown) => {
      document.dispatchEvent(new CustomEvent("story:thread-question", { detail: shown }));
    }, detail);
  const waitingCard = `${THREAD_AREA} :is(.ui-block-card[data-status="pending"], .question-prompt-bubble:not([data-state="done"]))`;
  for (const [name, spec] of [
    ["confirm card", confirm],
    ["question card", undefined],
  ] as const) {
    const requestId = `thread ${name}`;
    const prompt = {
      type: "prompt",
      requestId,
      agentId: "chief",
      threadId: "live-call-thread",
      turnId,
      questions: [question],
    };
    const promptUiBlock = spec && { version: 1, blockId: requestId, spec, state: { status: "pending" } };
    const questionPrompt = { requestId, questions: [question], resolution: null };
    const openRecord = message(`record ${name}`, "assistant", "", {
      itemType: "question_prompt",
      createdAt: "2026-08-19T10:01:00.000Z",
      questionPrompt,
      ...(promptUiBlock ? { uiBlock: promptUiBlock } : {}),
    });
    const closedRecord = {
      ...openRecord,
      questionPrompt: { ...questionPrompt, resolution: { status: "answered", responses: {} } },
      ...(promptUiBlock
        ? {
            uiBlock: {
              ...promptUiBlock,
              state: { status: "answered", response: { actionId: "open" }, outcome: "Open the epic" },
            },
          }
        : {}),
    };
    await step({ messages: loaded });
    await page.waitForTimeout(CARD_WAIT_MS);
    await step({ messages: [...loaded, openRecord], prompt, promptUiBlock });
    await page.locator(waitingCard).waitFor();
    await step({ messages: [...loaded, openRecord], prompt, promptUiBlock });
    await page.waitForTimeout(CARD_WAIT_MS);
    await scrollToLatest(page, THREAD_AREA);
    const before = await page.locator(waitingCard).evaluate((card) => card.clientHeight);
    await record(page, "thread-11", THREAD_AREA);
    await page
      .locator(waitingCard)
      .locator(spec ? "button:has-text('Open the epic')" : 'input[type="radio"][value="Launch"]')
      .click();
    await page.locator(waitingCard).waitFor({ state: "detached" });
    await page.evaluate((selector) => {
      const opened = new MutationObserver(() => {
        if (!document.querySelector(selector)) return;
        opened.disconnect();
        document.body.dataset.openedAgain = "";
      });
      delete document.body.dataset.openedAgain;
      opened.observe(document.body, { childList: true, subtree: true, attributes: true });
    }, waitingCard);
    await step({ messages: [...loaded, openRecord] });
    await page.waitForTimeout(700);
    await step({ messages: [...loaded, closedRecord] });
    await page.waitForTimeout(CARD_WAIT_MS);
    const samples = await recorded(page);
    const lost =
      before -
      (await page
        .locator(`${THREAD_AREA} :is(.ui-block-card, .question-prompt-bubble)`)
        .last()
        .evaluate((card) => card.clientHeight));
    const openedAgain = await page.evaluate(() => document.body.dataset.openedAgain !== undefined);
    check(
      `Side thread: an answered ${name} stays closed and keeps the text in place`,
      !openedAgain &&
        movedDown(samples) <= Math.max(0, lost - ROOM_LIMIT) + 1 &&
        last(samples).top !== null &&
        last(samples).room > 0,
      { openedAgain, lost, movedDown: movedDown(samples), after: last(samples) },
    );
  }
}

const browser = await chromium.launch({ channel: "chrome", args: ["--disable-smooth-scrolling"] });
try {
  const size = { viewport: { width: 1100, height: 820 } };
  const pages = await Promise.all(Array.from({ length: 6 + LATE_RECORDS.length }, () => browser.newPage(size)));
  for (const page of pages) page.setDefaultTimeout(120_000);
  const [classic, natural, thread, loaded, cards, threadQuestion, ...late] = pages;
  assert.ok(classic && natural && thread && loaded && cards && threadQuestion, "A page is missing.");
  await Promise.all([
    checkChat(classic, "classic"),
    checkChat(natural, "natural"),
    checkThread(thread),
    checkPages(loaded),
    checkCards(cards),
    checkThreadQuestion(threadQuestion),
    ...late.map((page, index) => {
      const record = LATE_RECORDS[index];
      assert.ok(record, "A late record is missing.");
      return checkLateRecord(page, record);
    }),
  ]);
  report.passed = report.checks.length === 27 && report.checks.every(({ passed }) => passed);
} finally {
  await browser.close();
  mkdirSync(out, { recursive: true });
  writeFileSync(resolve(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
}
assert.ok(report.passed, "The chat moved. See report.json.");
