/**
 * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): where a dragged rail button
 * would drop, and how far the other buttons slide aside to show it. Pure: it reads the places measured
 * when the drag began, as the sidebar's drag model does (`sidebar-drag-model.ts`), so the buttons that
 * slide do not move the drop places under the pointer.
 */
import type { RailPlace, RailZone, ResolvedRail } from "./rail-layout";

export interface RailSlot {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface RailDragGeometry {
  nav: RailSlot;
  /** The top group (Agents, the pages, More) and the bottom group (Usage … Settings). */
  top: RailSlot;
  bottom: RailSlot;
  /** The server button; null when the rail has none. */
  server: RailSlot | null;
  /** The open server menu's list of rail rows. */
  menu: RailSlot | null;
  /** Rail buttons by id, and `more` for the More button that ends the top group. */
  slots: ReadonlyMap<string, RailSlot>;
  rows: ReadonlyMap<string, RailSlot>;
  gap: number;
  rowGap: number;
  /** The height a button from the menu takes on the rail. */
  buttonHeight: number;
}

export type RailDragSourceKind = "rail" | "menu";

export interface RailDropTarget {
  place: RailPlace;
  index: number;
  /** Dropped on the server button (it lights up and takes the button at the end of its menu). */
  button: boolean;
}

export const RAIL_MORE_SLOT = "more";

/** How far around the server button a drop still lands on it. */
const SERVER_HIT_SLOP = 6;
/** How far right of the rail a drag still aims at the rail (from the menu, the pointer comes from there). */
const RAIL_HIT_SLOP = 28;

function inside(x: number, y: number, slot: RailSlot | null, slop = 0): boolean {
  return (
    slot !== null && x >= slot.left - slop && x <= slot.right + slop && y >= slot.top - slop && y <= slot.bottom + slop
  );
}

function center(slot: RailSlot | undefined): number {
  return slot ? (slot.top + slot.bottom) / 2 : Number.POSITIVE_INFINITY;
}

export function railPlaceOfId(resolved: ResolvedRail, id: string): { place: RailPlace; index: number } | null {
  for (const place of ["top", "bottom", "server"] as const) {
    const index = resolved[place].indexOf(id);
    if (index >= 0) return { place, index };
  }
  return null;
}

/** Whether dropping there leaves everything where it is. */
export function railDropIsNoop(resolved: ResolvedRail, id: string, target: RailDropTarget): boolean {
  const now = railPlaceOfId(resolved, id);
  return now !== null && now.place === target.place && now.index === target.index;
}

export function railDropTargetAt(
  geometry: RailDragGeometry,
  resolved: ResolvedRail,
  source: { id: string; kind: RailDragSourceKind },
  point: { x: number; y: number },
  options: { overflow: boolean },
): RailDropTarget | null {
  const { x, y } = point;
  const others = (place: RailPlace) => resolved[place].filter((id) => id !== source.id);
  if (options.overflow && inside(x, y, geometry.server, SERVER_HIT_SLOP)) {
    // A row dropped back on its own button stays where it was.
    if (source.kind === "menu") return null;
    return { place: "server", index: others("server").length, button: true };
  }
  if (options.overflow && inside(x, y, geometry.menu)) {
    if (source.kind === "rail") return { place: "server", index: others("server").length, button: false };
    const index = others("server").filter((id) => center(geometry.rows.get(id)) < y).length;
    return { place: "server", index, button: false };
  }
  const nav = geometry.nav;
  if (x < nav.left - RAIL_HIT_SLOP || x > nav.right + RAIL_HIT_SLOP || y < nav.top || y > nav.bottom) return null;
  const split = (geometry.top.bottom + geometry.bottom.top) / 2;
  const zone: RailZone = y < split ? "top" : "bottom";
  const index = others(zone).filter((id) => center(geometry.slots.get(id)) < y).length;
  return { place: zone, index, button: false };
}

function order(resolved: ResolvedRail, place: RailPlace, id: string, target: RailDropTarget | null): string[] {
  const next = resolved[place].filter((other) => other !== id);
  if (target?.place === place) next.splice(Math.min(target.index, next.length), 0, id);
  return next;
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => right[index] === id);
}

/**
 * The vertical offset of each rail button (and of More, `RAIL_MORE_SLOT`) that shows the drop: the top
 * group grows down from its first button, the bottom group up from its last, as their layout does. A
 * button that leaves a group closes its gap. No target: nothing moves.
 */
export function railDragOffsets(
  geometry: RailDragGeometry,
  resolved: ResolvedRail,
  source: { id: string; kind: RailDragSourceKind },
  target: RailDropTarget | null,
): Record<string, number> {
  const offsets: Record<string, number> = {};
  if (!target) return offsets;
  const height = (id: string) => {
    const slot = geometry.slots.get(id);
    return id === source.id && (!slot || source.kind === "menu")
      ? geometry.buttonHeight
      : slot
        ? slot.bottom - slot.top
        : 0;
  };
  const sourceHeight = height(source.id);
  const set = (id: string, top: number) => {
    const slot = geometry.slots.get(id);
    if (!slot || id === source.id) return;
    const offset = top - slot.top;
    if (Math.abs(offset) >= 0.5) offsets[id] = offset;
  };
  for (const zone of ["top", "bottom"] as const) {
    const current = resolved[zone];
    const next = order(resolved, zone, source.id, target);
    if (sameOrder(current, next)) continue;
    const size = (id: string) => (id === source.id ? sourceHeight : height(id));
    if (zone === "top") {
      const first = current[0];
      let y = (first ? geometry.slots.get(first)?.top : undefined) ?? geometry.slots.get(RAIL_MORE_SLOT)?.top ?? 0;
      for (const id of next) {
        set(id, y);
        y += size(id) + geometry.gap;
      }
      set(RAIL_MORE_SLOT, y);
    } else {
      let y = geometry.bottom.bottom;
      for (const id of [...next].reverse()) {
        y -= size(id);
        set(id, y);
        y -= geometry.gap;
      }
    }
  }
  return offsets;
}

/** The offsets of the rows in the server menu while one of them is dragged to another place in it. */
export function railRowOffsets(
  geometry: RailDragGeometry,
  resolved: ResolvedRail,
  source: { id: string; kind: RailDragSourceKind },
  target: RailDropTarget | null,
): Record<string, number> {
  const offsets: Record<string, number> = {};
  if (source.kind !== "menu" || target?.place !== "server") return offsets;
  const current = resolved.server;
  const next = order(resolved, "server", source.id, target);
  const first = current[0];
  let y = (first ? geometry.rows.get(first)?.top : undefined) ?? 0;
  for (const id of next) {
    const slot = geometry.rows.get(id);
    if (!slot) continue;
    const offset = y - slot.top;
    if (id !== source.id && Math.abs(offset) >= 0.5) offsets[id] = offset;
    y += slot.bottom - slot.top + geometry.rowGap;
  }
  return offsets;
}
