// Fork (docs/fork/FEATURES.md #200, "Working sidebar filter tab"): adds a Working tab next to All and Unread
// showing only currently working bots, hiding empty folders/subfolders and non-working pinned bots,
// auto-expanding working folders without mutating All's saved collapsed state, and showing a clean empty state.
import type { ChannelSummary, SidebarLayoutSnapshot } from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import { Sidebar } from "@openbot/ui/features/sidebar/Sidebar";
import type { SidebarPinnedItem } from "@openbot/ui/features/sidebar/sidebar-pins";
import {
  SIDEBAR_DEFAULT_TAB_IDS,
  SIDEBAR_UNREAD_TAB_ID,
  SIDEBAR_WORKING_TAB_ID,
} from "@openbot/ui/features/sidebar/sidebar-tabs";
import type { SidebarAgentState } from "@openbot/ui/features/sidebar/sidebar-types";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { readSidebarTabs, writeSidebarTabs } from "./features/sidebar/sidebar-tabs-storage";
import { STORY_AGENTS } from "./preview/fixtures";

const folder = {
  eng: "20000000-0000-4000-8000-000000000001",
  frontend: "20000000-0000-4000-8000-000000000002",
  backend: "20000000-0000-4000-8000-000000000003",
  emptyGroup: "20000000-0000-4000-8000-000000000004",
  org: "20000000-0000-4000-8000-000000000005",
  team: "20000000-0000-4000-8000-000000000006",
  squad: "20000000-0000-4000-8000-000000000007",
};

const template = STORY_AGENTS[0];
if (!template) throw new Error("no story agent");
const makeAgent = (id: string, name: string): AgentProfile => ({
  ...template,
  id,
  name,
  threadId: `thread-${id}`,
});

const agents: AgentProfile[] = [
  makeAgent("pin-work", "Pinned Working"),
  makeAgent("pin-idle", "Pinned Idle"),
  makeAgent("eng-work", "Eng Working"),
  makeAgent("eng-idle", "Eng Idle"),
  makeAgent("fe-routine", "Frontend Routine"),
  makeAgent("fe-unread", "Frontend Unread"),
  makeAgent("be-wait", "Backend Waiting"),
  makeAgent("empty-idle", "Marketing Idle"),
  makeAgent("deep-work", "Deep Squad Bot"),
  makeAgent("unassigned-work", "Unassigned Working"),
  makeAgent("unassigned-idle", "Unassigned Idle"),
  makeAgent("hidden-work", "Hidden Working"),
];

const channels: ChannelSummary[] = [
  {
    id: "chan-1",
    name: "General",
    title: "",
    instructions: "",
    members: [{ agentId: "eng-work" }],
    leadAgentId: null,
    archived: false,
    revision: 1,
    createdAt: "2026-01-01T09:00:00.000Z",
    unreadCount: 2,
    activeTasks: 1,
    lastMessage: { at: "2026-01-01T10:00:00.000Z", text: "Hello", authorName: "Eng Working" },
  },
];

const layout: SidebarLayoutSnapshot = {
  revision: 1,
  sections: [
    { id: folder.eng, name: "Engineering" },
    { id: folder.frontend, name: "Frontend", parentId: folder.eng },
    { id: folder.backend, name: "Backend", parentId: folder.eng },
    { id: folder.emptyGroup, name: "Marketing" },
    { id: folder.org, name: "Org" },
    { id: folder.team, name: "Team", parentId: folder.org },
    { id: folder.squad, name: "Squad", parentId: folder.team },
  ],
  order: [
    "people",
    folder.eng,
    folder.frontend,
    folder.backend,
    folder.emptyGroup,
    folder.org,
    folder.team,
    folder.squad,
    "unassigned",
  ],
  agentAssignments: {
    "pin-work": folder.eng,
    "pin-idle": folder.eng,
    "eng-work": folder.eng,
    "eng-idle": folder.eng,
    "fe-routine": folder.frontend,
    "fe-unread": folder.frontend,
    "be-wait": folder.backend,
    "empty-idle": folder.emptyGroup,
    "deep-work": folder.squad,
    "chan-1": folder.eng,
  },
  agentOrder: [...agents.map((a) => a.id), "chan-1"],
};

const defaultStates: Record<string, SidebarAgentState> = {
  "pin-work": { kind: "working" },
  "eng-work": { kind: "working" },
  "fe-routine": { kind: "routine", phase: "running", count: 1 },
  "fe-unread": { kind: "unread", count: 3 },
  "be-wait": { kind: "waiting", reason: "approval", detail: "Run build" },
  "deep-work": { kind: "working" },
  "unassigned-work": { kind: "working" },
  "hidden-work": { kind: "working" },
};

function renderSidebar(options?: {
  states?: Record<string, SidebarAgentState>;
  collapsed?: string[];
  pinned?: SidebarPinnedItem[];
  tabIds?: string[];
  chatOrder?: "manual" | "recent" | "unread-group" | "unread-first";
}) {
  const [states, setStates] = createSignal<Record<string, SidebarAgentState>>(options?.states ?? defaultStates);
  const [collapsed, setCollapsed] = createSignal<string[]>(options?.collapsed ?? [folder.eng, folder.squad]);
  const [tabIds, setTabIds] = createSignal<string[] | undefined>(options?.tabIds);
  const [activeAgentId, setActiveAgentId] = createSignal("eng-work");
  const onToggleSection = vi.fn((sectionId: string) => {
    setCollapsed((current) =>
      current.includes(sectionId) ? current.filter((id) => id !== sectionId) : [...current, sectionId],
    );
  });

  const view = render(() => (
    <Sidebar
      serverName="Local"
      agents={agents}
      channels={channels}
      activeAgentId={activeAgentId()}
      people={[]}
      directThreads={[]}
      activeDirectMemberId={null}
      agentStates={states()}
      agentMoods={{}}
      layout={layout}
      collapsedSectionIds={collapsed()}
      foldersSupported
      chatOrder={options?.chatOrder ?? "manual"}
      tabIds={tabIds()}
      onTabIdsChange={setTabIds}
      onMutateLayout={async () => undefined}
      onToggleSection={onToggleSection}
      pinnedItems={
        options?.pinned ?? [
          { kind: "agent", id: "pin-work" },
          { kind: "agent", id: "pin-idle" },
        ]
      }
      userHiddenAgents={[{ agentId: "hidden-work", hiddenAt: "2026-12-01T00:00:00.000Z" }]}
      peopleOrder={[]}
      onPin={() => undefined}
      onUnpin={() => undefined}
      onReorderPinned={() => undefined}
      onReorderPeople={() => undefined}
      onSelectAgent={setActiveAgentId}
      onSelectPerson={() => undefined}
      onCreateAgent={() => undefined}
      onEditAgent={() => undefined}
      onDeleteAgent={async () => undefined}
      compact={false}
      onExpand={() => undefined}
      onOpenSearch={() => undefined}
      onOpenMarketplace={() => undefined}
    />
  ));

  flush();
  return { ...view, states, setStates, collapsed, setCollapsed, onToggleSection, setActiveAgentId };
}

function getTab(namePrefix: string) {
  const tab = screen.getAllByRole("tab").find((el) => el.textContent?.startsWith(namePrefix));
  if (!tab) throw new Error(`Tab starting with "${namePrefix}" not found`);
  return tab;
}

function getSectionButton(container: HTMLElement, sectionId: string): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>(`[data-section-id="${sectionId}"] > header button`);
  if (!button) throw new Error(`Section header button for "${sectionId}" not found`);
  return button;
}

function clickTab(namePrefix: string) {
  fireEvent.click(getTab(namePrefix));
  flush();
}

describe("Working sidebar filter tab", () => {
  it("renders Working next to All and Unread with accurate live working count badge", () => {
    const { setStates } = renderSidebar();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["All", "Unread22 unread", "Working55 working"]);

    // Working agents (excluding user-hidden hidden-work):
    // pin-work, eng-work, fe-routine (running), deep-work, unassigned-work = 5
    expect(within(getTab("Working")).getByText("5")).toBeTruthy();
    expect(within(getTab("Working")).getByText("5 working")).toBeTruthy();
    expect(within(getTab("Unread")).getByText("2")).toBeTruthy();
    expect(within(getTab("Unread")).getByText("2 unread")).toBeTruthy();

    // Live update: stop two working bots -> count drops to 3
    setStates((current) => {
      const next = { ...current };
      delete next["pin-work"];
      delete next["unassigned-work"];
      return next;
    });
    flush();
    expect(within(getTab("Working")).getByText("3")).toBeTruthy();
    expect(within(getTab("Working")).getByText("3 working")).toBeTruthy();

    // Stop all working bots -> badge disappears
    setStates({});
    flush();
    expect(getTab("Working").textContent).toBe("Working");
  });

  it("filters to only working bots, hides empty sections/subfolders, and renders nested working paths", () => {
    const { container } = renderSidebar();
    clickTab("Working");

    const nav = screen.getByRole("navigation", { name: "Chat list" });

    // Pinned strip shows ONLY Pinned Working, NOT Pinned Idle
    const pinnedRegion = within(nav).getByRole("region", { name: "Pinned chats" });
    expect(within(pinnedRegion).getByText("Pinned Working")).toBeTruthy();
    expect(within(pinnedRegion).queryByText("Pinned Idle")).toBeNull();

    // Working bots appear
    expect(within(nav).getByText("Eng Working")).toBeTruthy();
    expect(within(nav).getByText("Frontend Routine")).toBeTruthy();
    expect(within(nav).getByText("Deep Squad Bot")).toBeTruthy();
    expect(within(nav).getByText("Unassigned Working")).toBeTruthy();

    // Non-working bots, channels, and hidden bots disappear
    expect(within(nav).queryByText("Eng Idle")).toBeNull();
    expect(within(nav).queryByText("Frontend Unread")).toBeNull();
    expect(within(nav).queryByText("Backend Waiting")).toBeNull();
    expect(within(nav).queryByText("Marketing Idle")).toBeNull();
    expect(within(nav).queryByText("Unassigned Idle")).toBeNull();
    expect(within(nav).queryByText("Hidden Working")).toBeNull();
    expect(within(nav).queryByText("General")).toBeNull();

    // Folders with 0 working bots (Marketing, Backend) are completely hidden
    expect(container.querySelector(`[data-section-id="${folder.emptyGroup}"]`)).toBeNull();
    expect(container.querySelector(`[data-section-id="${folder.backend}"]`)).toBeNull();

    // 3-level nested folder with 0 direct working bots in Org and Team:
    // Org and Team are headless (no empty headers), Squad renders "Org / Team / Squad"
    const orgSection = container.querySelector(`[data-section-id="${folder.org}"]`);
    const teamSection = container.querySelector(`[data-section-id="${folder.team}"]`);
    const squadSection = container.querySelector(`[data-section-id="${folder.squad}"]`);
    expect(orgSection?.hasAttribute("data-headless")).toBe(true);
    expect(teamSection?.hasAttribute("data-headless")).toBe(true);
    expect(squadSection?.hasAttribute("data-headless")).toBe(false);
    expect(getSectionButton(container, folder.squad).textContent).toBe("Org / Team / Squad");
  });

  it("hides the pinned strip completely when no pinned bot is working", () => {
    renderSidebar({
      states: {
        "eng-work": { kind: "working" },
      },
    });
    clickTab("Working");
    const nav = screen.getByRole("navigation", { name: "Chat list" });
    expect(within(nav).queryByRole("region", { name: "Pinned chats" })).toBeNull();
    expect(within(nav).getByText("Eng Working")).toBeTruthy();
  });

  it("auto-expands folders in Working, counts only working bots when collapsed, and preserves All collapsed state", () => {
    const { container, collapsed, onToggleSection } = renderSidebar({
      collapsed: [folder.eng, folder.squad],
    });

    // In All: Engineering and Squad start collapsed
    expect(getSectionButton(container, folder.eng).getAttribute("aria-expanded")).toBe("false");
    expect(getSectionButton(container, folder.squad).getAttribute("aria-expanded")).toBe("false");

    // Switch to Working: both Engineering and Squad auto-expand so working bots aren't buried
    clickTab("Working");
    expect(getSectionButton(container, folder.eng).getAttribute("aria-expanded")).toBe("true");
    expect(getSectionButton(container, folder.squad).getAttribute("aria-expanded")).toBe("true");
    expect(onToggleSection).not.toHaveBeenCalled();

    // Collapse Engineering inside Working: shows "(2)" (Eng Working + Frontend Routine ONLY) and no unread badge
    fireEvent.click(getSectionButton(container, folder.eng));
    flush();
    const collapsedEng = getSectionButton(container, folder.eng);
    expect(collapsedEng.getAttribute("aria-expanded")).toBe("false");
    expect(within(collapsedEng).getByText("(2)")).toBeTruthy();
    expect(within(collapsedEng).getByText("2 chats")).toBeTruthy();
    expect(within(collapsedEng).queryByText(/unread/i)).toBeNull();
    // Saved collapsed state in All MUST NOT have been mutated!
    expect(onToggleSection).not.toHaveBeenCalled();

    // Switch Working -> Unread -> All: saved collapsed state in All is 100% preserved
    clickTab("Unread");
    clickTab("All");
    expect(collapsed()).toEqual([folder.eng, folder.squad]);
    expect(getSectionButton(container, folder.eng).getAttribute("aria-expanded")).toBe("false");
    expect(getSectionButton(container, folder.squad).getAttribute("aria-expanded")).toBe("false");
    expect(onToggleSection).not.toHaveBeenCalled();
  });

  it("shows clean subtle empty state when 0 bots are working", () => {
    const { setStates } = renderSidebar({
      states: { "fe-unread": { kind: "unread", count: 2 } },
    });
    clickTab("Working");

    const nav = screen.getByRole("navigation", { name: "Chat list" });
    expect(within(nav).getByText("No bots working right now")).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: "Clear filters" })).toBeNull();
    expect(within(nav).queryByRole("region", { name: "Pinned chats" })).toBeNull();

    // When a bot starts working, empty state disappears and bot appears immediately
    setStates({ "eng-work": { kind: "working" } });
    flush();
    expect(within(nav).queryByText("No bots working right now")).toBeNull();
    expect(within(nav).getByText("Eng Working")).toBeTruthy();
  });

  it("immediately removes a bot that finishes working even while pointer is in sidebar list", () => {
    const { setStates } = renderSidebar({
      states: { "eng-work": { kind: "working" } },
    });
    clickTab("Working");
    const nav = screen.getByRole("navigation", { name: "Chat list" });
    expect(within(nav).getByText("Eng Working")).toBeTruthy();

    // Simulate pointer hovering inside the sidebar list
    fireEvent.pointerOver(within(nav).getByText("Eng Working"));
    flush();

    // Bot finishes working -> transitions to unread -> must leave Working view immediately
    setStates({ "eng-work": { kind: "unread", count: 1 } });
    flush();
    expect(within(nav).queryByText("Eng Working")).toBeNull();
    expect(within(nav).getByText("No bots working right now")).toBeTruthy();
  });

  it("excludes Waiting and Unread groups in Working even when chatOrder is unread-group", () => {
    renderSidebar({ chatOrder: "unread-group" });
    clickTab("Working");
    const nav = screen.getByRole("navigation", { name: "Chat list" });
    expect(within(nav).queryByText("Needs you")).toBeNull();
    expect(within(nav).queryByText("Backend Waiting")).toBeNull();
    expect(within(nav).queryByText("Frontend Unread")).toBeNull();
    expect(within(nav).getByText("Eng Working")).toBeTruthy();
  });
});

describe("sidebar tabs storage migration", () => {
  function memoryStorage(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial));
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      dump: () => Object.fromEntries(map),
    };
  }

  it("includes both unread and working in SIDEBAR_DEFAULT_TAB_IDS", () => {
    expect(SIDEBAR_DEFAULT_TAB_IDS).toEqual([SIDEBAR_UNREAD_TAB_ID, SIDEBAR_WORKING_TAB_ID]);
  });

  it("migrates legacy v1 saved tabs to include working right after unread", () => {
    const storage = memoryStorage({
      "openbot:sidebar-tabs:v1": JSON.stringify({ local: ["unread", "folder:work"] }),
    });
    expect(readSidebarTabs(storage)).toEqual({
      local: ["unread", "working", "folder:work"],
    });
    expect(storage.dump()["openbot:sidebar-tabs:v2"]).toBe(
      JSON.stringify({ local: ["unread", "working", "folder:work"] }),
    );
  });

  it("respects v2 when user explicitly turns off working tab", () => {
    const storage = memoryStorage();
    writeSidebarTabs({ local: ["unread"] }, storage);
    expect(readSidebarTabs(storage)).toEqual({ local: ["unread"] });
  });
});
