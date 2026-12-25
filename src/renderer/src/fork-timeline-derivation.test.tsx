import type { AgentMessage } from "@openbot/ui/data";
import { render } from "@solidjs/testing-library";
import { createEffect, createRoot, createSignal, createStore, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { StoryConversation } from "../stories/conversation-story-support";
import { createStoredMessage, updateStored } from "./app-stored-values";
import type { ConversationProps } from "./features/conversation/conversation-types";
import { createScrollStore } from "./features/conversation/stores/scroll-store";
import { type TurnStepLines, writeTurnStepLine } from "./features/conversation/turn-step-lines";
import { createTurnSteps } from "./features/conversation/turn-steps";

// Fork (docs/fork/FEATURES.md, perf F4): a delta wakes only its row; another agent's tool progress wakes nothing.

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function at(minute: number): string {
  return new Date(Date.UTC(2026, 10, 29, 10, minute)).toISOString();
}

function history(turns: number): AgentMessage[] {
  return Array.from({ length: turns }, (_, index) => [
    createStoredMessage({
      id: `ask-${index}`,
      turnId: `turn-${index}`,
      author: "you",
      body: `Question ${index}`,
      time: "10:00",
      createdAt: at(index),
      kind: "text",
    }),
    createStoredMessage({
      id: `answer-${index}`,
      turnId: `turn-${index}`,
      author: "agent",
      body: `Answer ${index}`,
      time: "10:00",
      createdAt: at(index),
      kind: "text",
    }),
  ]).flat();
}

function liveTurn() {
  const thinking = createStoredMessage({
    id: "thinking:live",
    turnId: "turn-live",
    author: "agent",
    body: "",
    time: "11:00",
    createdAt: at(50),
    kind: "thinking",
    items: ["Checking the release notes first.", "Now the"],
    itemIds: ["turn-live:narration:1", "turn-live:narration:2"],
    itemCreatedAt: [at(51), at(52)],
    itemStreaming: [false, true],
  });
  const reply = createStoredMessage({
    id: "reply-live",
    turnId: "turn-live",
    author: "agent",
    body: "Draft",
    time: "11:00",
    createdAt: at(53),
    kind: "text",
    streaming: true,
  });
  return { thinking, reply };
}

function mountStore(messages: () => AgentMessage[], activeTurnId: () => string | null) {
  const props = {
    runtime: {},
    get messages() {
      return messages();
    },
    get activeTurnId() {
      return activeTurnId();
    },
    responseStyle: "natural",
    agent: { id: "chief", name: "Chief", provider: "claude", threadId: "thread-chief" },
    server: { id: "local", kind: "local" },
    loaded: true,
    hasOlder: false,
    onMarkRead: async () => undefined,
  };
  if (!stubbed<ConversationProps>(props)) throw new Error("no props");
  return createRoot((dispose) => {
    const store = createScrollStore({
      props,
      markingRead: () => false,
      setMarkingRead: () => undefined,
      setComposerError: () => undefined,
      pendingMessages: () => [],
      arrivalPlacedSendIds: () => new Set(),
      ownSendTimes: () => new Map(),
      handedOverRowKeys: () => new Map(),
      elements: {
        scrollElement: () => undefined,
        virtualRoot: () => undefined,
        unreadMessagesDivider: () => undefined,
      },
      sticky: {
        getStickToLatest: () => true,
        setStickToLatest: () => undefined,
        getCurrentUnreadCount: () => 0,
        followLatest: () => undefined,
      },
      drawsAllRows: () => false,
      keepsLoadedRows: () => false,
      opening: () => false,
    });
    return { store, dispose };
  });
}

function count(read: () => unknown): { runs: () => number; dispose: () => void } {
  let runs = 0;
  const dispose = createRoot((done) => {
    createEffect(
      () => {
        runs += 1;
        return read();
      },
      () => undefined,
    );
    return done;
  });
  flush();
  return { runs: () => runs, dispose };
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("the timeline of the open chat", () => {
  it("keeps its rows when a narration delta or a reply delta arrives", () => {
    const { thinking, reply } = liveTurn();
    const [messages] = createSignal([...history(40), thinking, reply]);
    const { store, dispose } = mountStore(messages, () => "turn-live");
    cleanups.push(dispose);
    const timeline = count(() => store.timelineMessages());
    cleanups.push(timeline.dispose);
    const before = store.timelineMessages();
    const shownNote = before.find((row) => row.id === "turn-live:narration:1");
    expect(shownNote?.body).toBe("Checking the release notes first.");
    expect(before.some((row) => row.id === "turn-live:narration:2")).toBe(false);
    const note = count(() => shownNote?.body);
    const otherRow = before.find((row) => row.id === "answer-3");
    const other = count(() => otherRow?.body);
    cleanups.push(note.dispose, other.dispose);

    for (let delta = 0; delta < 20; delta += 1) {
      updateStored(thinking, {
        ...thinking,
        items: ["Checking the release notes first.", `Now the${" tag".repeat(delta + 1)}`],
      });
      updateStored(reply, { ...reply, body: `${reply.body} more` });
      flush();
    }

    expect(store.timelineMessages()).toBe(before);
    expect(timeline.runs()).toBe(1);
    expect(other.runs()).toBe(1);
    expect(note.runs()).toBe(1);
  });

  it("changes only the row whose narration text changed, in place", () => {
    const { thinking, reply } = liveTurn();
    const [messages] = createSignal([...history(10), thinking, reply]);
    const { store, dispose } = mountStore(messages, () => null);
    cleanups.push(dispose);
    const before = store.timelineMessages();
    const first = before.find((row) => row.id === "turn-live:narration:1");
    const second = before.find((row) => row.id === "turn-live:narration:2");
    expect(second?.body).toBe("Now the");
    const firstBody = count(() => first?.body);
    const secondBody = count(() => second?.body);
    const timeline = count(() => store.timelineMessages());
    cleanups.push(firstBody.dispose, secondBody.dispose, timeline.dispose);

    updateStored(thinking, {
      ...thinking,
      items: ["Checking the release notes first.", "Now the tag matches the changelog."],
    });
    flush();

    expect(store.timelineMessages()).toBe(before);
    expect(second?.body).toBe("Now the tag matches the changelog.");
    expect(secondBody.runs()).toBe(2);
    expect(firstBody.runs()).toBe(1);
    expect(timeline.runs()).toBe(1);
  });

  it("adds a new narration row and keeps every other row object", () => {
    const { thinking, reply } = liveTurn();
    const [messages] = createSignal([...history(10), thinking, reply]);
    const { store, dispose } = mountStore(messages, () => null);
    cleanups.push(dispose);
    const before = store.timelineMessages();

    updateStored(thinking, {
      ...thinking,
      items: [...(thinking.items ?? []), "Reading the third file now."],
      itemIds: [...(thinking.itemIds ?? []), "turn-live:narration:3"],
      itemCreatedAt: [...(thinking.itemCreatedAt ?? []), at(52)],
      itemStreaming: [false, false, false],
    });
    flush();

    const after = store.timelineMessages();
    expect(after).not.toBe(before);
    expect(after.map((row) => row.id)).toContain("turn-live:narration:3");
    for (const row of before) expect(after.find((next) => next.id === row.id)).toBe(row);
  });
});

describe("the steps of the open chat", () => {
  function mountSteps(lines: () => TurnStepLines) {
    const messages = [
      ...history(30),
      createStoredMessage({
        id: "thinking:turn-3",
        turnId: "turn-3",
        author: "agent",
        body: "",
        time: "10:00",
        createdAt: at(3),
        kind: "thinking",
        items: ["Reading"],
        itemIds: ["turn-3:reasoning"],
      }),
    ];
    return createRoot((dispose) => ({
      steps: createTurnSteps({ messages: () => messages, lines, activeTurnId: () => "turn-live" }),
      dispose,
    }));
  }

  it("does not wake for tool progress of another agent's turn", () => {
    const [lines, setLines] = createStore<Record<string, TurnStepLines[string]>>({}, { shallow: true });
    const { steps, dispose } = mountSteps(() => lines);
    cleanups.push(dispose);
    const rows = Array.from({ length: 30 }, (_, index) => count(() => steps.stepsAbove(`answer-${index}`)));
    const active = count(() => steps.activeSteps());
    cleanups.push(active.dispose, ...rows.map((row) => row.dispose));

    for (let line = 0; line < 25; line += 1) {
      setLines((draft) => {
        writeTurnStepLine(draft, "turn-of-another-agent", `Running tool ${line}`);
      });
      flush();
    }

    expect(rows.map((row) => row.runs())).toEqual(rows.map(() => 1));
    expect(active.runs()).toBe(1);

    setLines((draft) => {
      writeTurnStepLine(draft, "turn-3", "Read the changelog");
    });
    flush();
    expect(rows[3]?.runs()).toBe(2);
    expect(steps.stepsAbove("answer-3")?.map((step) => step.kind)).toEqual(["thinking", "progress"]);
    expect(rows.filter((row) => row.runs() > 1)).toHaveLength(1);
  });
});

describe("the drawn chat", () => {
  function rowOf(id: string): Element | null {
    return document.querySelector(`[data-chat-search-message="${id}"]`)?.closest(".virtual-chat-row") ?? null;
  }

  it("redraws only the narration row whose text changed", async () => {
    const { thinking, reply } = liveTurn();
    updateStored(reply, { ...reply, streaming: false, body: "The release is ready." });
    const [messages] = createSignal([...history(6), thinking, reply]);
    render(() => <StoryConversation messages={messages()} responseStyle="natural" activeTurnId={null} />);
    await expect.poll(() => rowOf("turn-live:narration:2")?.textContent ?? "").toContain("Now the");
    const ids = ["answer-2", "answer-5", "turn-live:narration:1", "reply-live"];
    const rows = new Map(ids.map((id) => [id, rowOf(id)]));
    const changed = rowOf("turn-live:narration:2");
    const touched = new Set<Element>();
    const observer = new MutationObserver((records) => {
      const drawn = [...document.querySelectorAll(".virtual-chat-row")];
      for (const record of records) {
        const row = drawn.find((candidate) => candidate.contains(record.target));
        if (row) touched.add(row);
      }
    });
    const list = document.querySelector(".virtual-chat-list");
    if (!list) throw new Error("no chat list");
    observer.observe(list, { subtree: true, childList: true, characterData: true, attributes: true });

    updateStored(thinking, {
      ...thinking,
      items: ["Checking the release notes first.", "Now the tag matches the changelog."],
      itemStreaming: [false, false],
    });
    flush();
    await expect.poll(() => changed?.textContent ?? "").toContain("matches the changelog");
    observer.disconnect();

    expect(rowOf("turn-live:narration:2")).toBe(changed);
    for (const [id, row] of rows) expect(rowOf(id), id).toBe(row);
    expect([...touched].filter((row) => row !== changed)).toEqual([]);
  });
});

describe("the row attributes that replace the :has() rules", () => {
  const rules: [string, string][] = [
    [
      '.virtual-chat-row:has(+ .virtual-chat-row[data-grouped="sender"] > .message-entry-agent:first-child) > .message-entry-agent:last-child',
      '.virtual-chat-row[data-next-grouped="agent"] > .message-entry-agent:last-child',
    ],
    [
      '.virtual-chat-row:has(+ .virtual-chat-row[data-grouped="sender"] > .message-entry-user:first-child) > .message-entry-user:last-child',
      '.virtual-chat-row[data-next-grouped="user"] > .message-entry-user:last-child',
    ],
    [".message-entry:has(.message-reaction-anchor)", ".message-entry[data-has-reactions]"],
    [".message-entry:has(.message-actions-open)", ".message-entry[data-actions-open]"],
  ];

  function matching(selector: string): string[] {
    return [...document.querySelectorAll(selector)].map(
      (element) => element.getAttribute("data-chat-search-message") ?? element.className.toString(),
    );
  }

  it("mark the same rows as the old selectors", async () => {
    const said = (id: string, author: "you" | "agent", minute: number, extra: Partial<AgentMessage> = {}) =>
      createStoredMessage({
        id,
        turnId: `turn-${Math.floor(minute / 10)}`,
        author,
        body: `Message ${id}`,
        time: "10:00",
        createdAt: at(minute),
        kind: "text",
        ...extra,
      });
    const messages = [
      said("u1", "you", 0),
      said("u2", "you", 1, { reaction: "👍" }),
      said("a1", "agent", 2),
      said("a2", "agent", 3),
      said("a3", "agent", 4, { reactions: [{ emoji: "🎉", actor: { kind: "user" } }] }),
      said("u3", "you", 30),
      said("a4", "agent", 31),
    ];
    render(() => <StoryConversation messages={messages} activeTurnId={null} />);
    await expect.poll(() => document.querySelectorAll(".virtual-chat-row").length).toBe(messages.length);
    await expect.poll(() => matching(rules[0]?.[1] ?? "").length).toBeGreaterThan(0);
    for (const [old, next] of rules) expect(matching(next), next).toEqual(matching(old));
    expect(matching(rules[2]?.[1] ?? "").length).toBeGreaterThan(0);
  });
});
