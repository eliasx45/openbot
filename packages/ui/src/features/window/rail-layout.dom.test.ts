// Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): the rail layout model and the
// drag geometry.
import { describe, expect, it } from "vitest";
import {
  RAIL_MORE_SLOT,
  type RailDragGeometry,
  type RailSlot,
  railDragOffsets,
  railDropIsNoop,
  railDropTargetAt,
  railRowOffsets,
} from "./rail-drag-geometry";
import {
  EMPTY_RAIL_LAYOUT,
  moveRailItem,
  parseRailLayout,
  type RailItemSpec,
  type RailLayout,
  railLayoutsEqual,
  resolveRailLayout,
  restoreRailItem,
} from "./rail-layout";

const SPECS: RailItemSpec[] = [
  { id: "workflows", zone: "top" },
  { id: "tasks", zone: "top" },
  { id: "schedule", zone: "top", hidden: true },
  { id: "usage", zone: "top" },
  { id: "usage-limits", zone: "bottom" },
  { id: "marketplace", zone: "bottom" },
  { id: "help", zone: "bottom" },
  { id: "settings", zone: "bottom" },
];

function move(layout: RailLayout, id: string, place: "top" | "bottom" | "server", index?: number, specs = SPECS) {
  return moveRailItem(layout, resolveRailLayout(layout, specs), id, { place, index });
}

/** Simulates a save and a restart: JSON out, JSON in. */
function persisted(layout: RailLayout): RailLayout {
  return parseRailLayout(JSON.parse(JSON.stringify(layout)));
}

describe("rail layout", () => {
  it("shows every button in its normal place by default", () => {
    expect(resolveRailLayout(EMPTY_RAIL_LAYOUT, SPECS)).toEqual({
      top: ["workflows", "tasks", "usage"],
      bottom: ["usage-limits", "marketplace", "help", "settings"],
      server: [],
    });
  });

  it("moves buttons into the server menu in drop order", () => {
    let layout = move(EMPTY_RAIL_LAYOUT, "marketplace", "server");
    layout = move(layout, "settings", "server");
    layout = move(layout, "help", "server");
    expect(resolveRailLayout(layout, SPECS)).toEqual({
      top: ["workflows", "tasks", "usage"],
      bottom: ["usage-limits"],
      server: ["marketplace", "settings", "help"],
    });
  });

  it("moves a button back to the rail at the place it is dropped", () => {
    let layout = move(EMPTY_RAIL_LAYOUT, "marketplace", "server");
    layout = move(layout, "settings", "server");
    layout = move(layout, "settings", "top", 1);
    expect(resolveRailLayout(layout, SPECS)).toEqual({
      top: ["workflows", "settings", "tasks", "usage"],
      bottom: ["usage-limits", "help"],
      server: ["marketplace"],
    });
  });

  it("puts a button back in its normal place with Move to rail", () => {
    let layout = move(EMPTY_RAIL_LAYOUT, "help", "server");
    layout = move(layout, "settings", "server");
    layout = restoreRailItem(layout, "help");
    expect(resolveRailLayout(layout, SPECS)).toEqual({
      top: ["workflows", "tasks", "usage"],
      bottom: ["usage-limits", "marketplace", "help"],
      server: ["settings"],
    });
  });

  it("reorders inside the rail and inside the server menu", () => {
    let layout = move(EMPTY_RAIL_LAYOUT, "usage", "top", 0);
    expect(resolveRailLayout(layout, SPECS).top).toEqual(["usage", "workflows", "tasks"]);
    layout = move(layout, "settings", "bottom", 0);
    expect(resolveRailLayout(layout, SPECS).bottom).toEqual(["settings", "usage-limits", "marketplace", "help"]);
    layout = move(layout, "marketplace", "server");
    layout = move(layout, "help", "server");
    layout = move(layout, "usage-limits", "server");
    layout = move(layout, "usage-limits", "server", 0);
    expect(resolveRailLayout(layout, SPECS).server).toEqual(["usage-limits", "marketplace", "help"]);
  });

  it("keeps the layout through a save and a restart", () => {
    let layout = move(EMPTY_RAIL_LAYOUT, "marketplace", "server");
    layout = move(layout, "help", "server");
    layout = move(layout, "settings", "top", 0);
    const restored = persisted(layout);
    expect(railLayoutsEqual(restored, layout)).toBe(true);
    expect(resolveRailLayout(restored, SPECS)).toEqual(resolveRailLayout(layout, SPECS));
  });

  it("reads a broken or foreign saved layout as the default", () => {
    expect(parseRailLayout(null)).toEqual(EMPTY_RAIL_LAYOUT);
    expect(parseRailLayout("server")).toEqual(EMPTY_RAIL_LAYOUT);
    expect(parseRailLayout({ server: "help", top: 3 })).toEqual(EMPTY_RAIL_LAYOUT);
    // Non-strings drop out; an id named twice keeps its first place, the server menu first.
    expect(parseRailLayout({ top: ["help", 4, ""], server: ["help", "help", "settings"] })).toEqual({
      top: [],
      bottom: [],
      server: ["help", "settings"],
    });
  });

  it("ignores unknown ids and puts new buttons in their normal place", () => {
    const saved = parseRailLayout({
      top: ["usage", "gone-page", "workflows"],
      bottom: ["settings", "old-button"],
      server: ["removed", "help"],
    });
    const specs: RailItemSpec[] = [...SPECS.slice(0, 2), { id: "brand-new", zone: "top" }, ...SPECS.slice(2)];
    expect(resolveRailLayout(saved, specs)).toEqual({
      // tasks was never placed: after workflows, its default neighbour; brand-new after tasks.
      top: ["usage", "workflows", "tasks", "brand-new"],
      bottom: ["usage-limits", "marketplace", "settings"],
      server: ["help"],
    });
  });

  it("keeps the place of a button that is not shown now", () => {
    // The Library is on another server; it comes back where it was.
    const specs: RailItemSpec[] = [...SPECS.slice(0, 2), { id: "library", zone: "top" }, ...SPECS.slice(2)];
    let layout = move(EMPTY_RAIL_LAYOUT, "library", "top", 0, specs);
    expect(resolveRailLayout(layout, specs).top).toEqual(["library", "workflows", "tasks", "usage"]);
    // Another server: no Library. A move there keeps the Library's saved place.
    layout = move(layout, "usage", "server", undefined, SPECS);
    expect(resolveRailLayout(layout, specs)).toMatchObject({
      top: ["library", "workflows", "tasks"],
      server: ["usage"],
    });
  });

  it("shows an unpinned page in the server menu, and nowhere on the rail", () => {
    const layout = parseRailLayout({ server: ["schedule"] });
    expect(resolveRailLayout(layout, SPECS).server).toEqual(["schedule"]);
    expect(resolveRailLayout(EMPTY_RAIL_LAYOUT, SPECS).top).not.toContain("schedule");
  });

  it("keeps buttons on the rail when there is no server menu", () => {
    const layout = move(EMPTY_RAIL_LAYOUT, "help", "server");
    expect(resolveRailLayout(layout, SPECS, { overflow: false })).toEqual({
      top: ["workflows", "tasks", "usage"],
      bottom: ["usage-limits", "marketplace", "help", "settings"],
      server: [],
    });
  });

  it("resets to the default layout", () => {
    let layout = move(EMPTY_RAIL_LAYOUT, "help", "server");
    layout = move(layout, "settings", "top", 0);
    expect(resolveRailLayout(EMPTY_RAIL_LAYOUT, SPECS)).not.toEqual(resolveRailLayout(layout, SPECS));
    expect(persisted(EMPTY_RAIL_LAYOUT)).toEqual(EMPTY_RAIL_LAYOUT);
  });
});

function slot(top: number, height = 36, left = 8, width = 36): RailSlot {
  return { top, bottom: top + height, left, right: left + width };
}

/** A rail 52 px wide: Agents at 40, three pages, More; the bottom group ends at 700; the server button below. */
function geometry(overrides: Partial<RailDragGeometry> = {}): RailDragGeometry {
  const slots = new Map<string, RailSlot>([
    ["agents", slot(40)],
    ["workflows", slot(82)],
    ["tasks", slot(124)],
    ["usage", slot(166)],
    [RAIL_MORE_SLOT, slot(208)],
    ["usage-limits", slot(538)],
    ["marketplace", slot(580)],
    ["help", slot(622)],
    ["settings", slot(664)],
  ]);
  return {
    nav: { top: 0, bottom: 800, left: 0, right: 52 },
    top: { top: 40, bottom: 244, left: 0, right: 52 },
    bottom: { top: 538, bottom: 700, left: 0, right: 52 },
    server: slot(720),
    menu: null,
    slots,
    rows: new Map(),
    gap: 6,
    rowGap: 0,
    buttonHeight: 36,
    ...overrides,
  };
}

const RESOLVED = resolveRailLayout(EMPTY_RAIL_LAYOUT, SPECS);

describe("rail drag geometry", () => {
  it("drops on the server button at the end of the server menu", () => {
    const target = railDropTargetAt(
      geometry(),
      RESOLVED,
      { id: "help", kind: "rail" },
      { x: 26, y: 738 },
      { overflow: true },
    );
    expect(target).toEqual({ place: "server", index: 0, button: true });
  });

  it("does not offer the server button without a server menu", () => {
    const target = railDropTargetAt(
      geometry(),
      RESOLVED,
      { id: "help", kind: "rail" },
      { x: 26, y: 738 },
      { overflow: false },
    );
    expect(target?.place).toBe("bottom");
  });

  it("aims at the rail group under the pointer, between the buttons it passes", () => {
    const source = { id: "settings", kind: "rail" as const };
    expect(railDropTargetAt(geometry(), RESOLVED, source, { x: 20, y: 600 }, { overflow: true })).toEqual({
      place: "bottom",
      index: 2,
      button: false,
    });
    expect(railDropTargetAt(geometry(), RESOLVED, source, { x: 20, y: 120 }, { overflow: true })).toEqual({
      place: "top",
      index: 1,
      button: false,
    });
    // Far right of the rail: no target, the button goes back.
    expect(railDropTargetAt(geometry(), RESOLVED, source, { x: 300, y: 120 }, { overflow: true })).toBeNull();
  });

  it("slides the bottom group up to make room and the source group closes its gap", () => {
    const source = { id: "settings", kind: "rail" as const };
    const target = { place: "top" as const, index: 1, button: false };
    const offsets = railDragOffsets(geometry(), RESOLVED, source, target);
    // Top: tasks, usage and More slide down one button; bottom: the rest slide down into Settings' gap.
    expect(offsets).toEqual({
      tasks: 42,
      usage: 42,
      [RAIL_MORE_SLOT]: 42,
      "usage-limits": 42,
      marketplace: 42,
      help: 42,
    });
  });

  it("swaps neighbours for a reorder in one group, like the sidebar", () => {
    const source = { id: "usage-limits", kind: "rail" as const };
    const target = { place: "bottom" as const, index: 1, button: false };
    expect(railDragOffsets(geometry(), RESOLVED, source, target)).toEqual({ marketplace: -42 });
    expect(railDropIsNoop(RESOLVED, "usage-limits", { place: "bottom", index: 0, button: false })).toBe(true);
    expect(railDragOffsets(geometry(), RESOLVED, source, null)).toEqual({});
  });

  it("reorders the rows of the server menu", () => {
    const resolved = { ...RESOLVED, server: ["a", "b", "c"] };
    const menu = { top: 300, bottom: 500, left: 60, right: 260 };
    const rows = new Map<string, RailSlot>([
      ["a", slot(310, 32, 64, 190)],
      ["b", slot(342, 32, 64, 190)],
      ["c", slot(374, 32, 64, 190)],
    ]);
    const shape = geometry({ menu, rows });
    const source = { id: "a", kind: "menu" as const };
    const target = railDropTargetAt(shape, resolved, source, { x: 120, y: 395 }, { overflow: true });
    expect(target).toEqual({ place: "server", index: 2, button: false });
    expect(railRowOffsets(shape, resolved, source, target)).toEqual({ b: -32, c: -32 });
    // Out of the menu, onto the rail: back to the bottom group.
    expect(railDropTargetAt(shape, resolved, source, { x: 30, y: 650 }, { overflow: true })?.place).toBe("bottom");
    // On its own server button: nothing changes.
    expect(railDropTargetAt(shape, resolved, source, { x: 26, y: 738 }, { overflow: true })).toBeNull();
  });
});
