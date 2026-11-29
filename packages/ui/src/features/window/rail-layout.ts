/**
 * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): where each left-rail button
 * shows. A button is on the rail, in its top group or its bottom group, or in the server menu (the
 * popup of the server button at the bottom of the rail), in an order the person chose.
 *
 * The saved layout names only the buttons the person placed. A button it does not name (new in this
 * version, or never moved) shows in its normal place: after the button that comes before it by
 * default. A button that is not shown now (an unpinned page, a server without the Library) keeps its
 * saved place for when it comes back.
 */
import { isDynamicRecord } from "@openbot/contracts/runtime-values";

export type RailZone = "top" | "bottom";
export type RailPlace = RailZone | "server";

export const RAIL_PLACES: readonly RailPlace[] = ["top", "bottom", "server"];

export interface RailLayout {
  top: readonly string[];
  bottom: readonly string[];
  server: readonly string[];
}

export const EMPTY_RAIL_LAYOUT: RailLayout = { top: [], bottom: [], server: [] };

/** A button the rail can show now, in the rail's default order. */
export interface RailItemSpec {
  id: string;
  zone: RailZone;
  /** Not on the rail now (an unpinned page). It still shows in the server menu when it was put there. */
  hidden?: boolean | undefined;
}

export interface ResolvedRail {
  top: string[];
  bottom: string[];
  server: string[];
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
}

/** A saved layout from storage. Anything else gives the default layout; an id named twice keeps its first place. */
export function parseRailLayout(value: unknown): RailLayout {
  if (!isDynamicRecord(value)) return EMPTY_RAIL_LAYOUT;
  const record = value;
  const seen = new Set<string>();
  const take = (ids: string[]) =>
    ids.filter((id) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  const server = take(stringList(record.server));
  const top = take(stringList(record.top));
  const bottom = take(stringList(record.bottom));
  return { top, bottom, server };
}

export function railLayoutIsEmpty(layout: RailLayout): boolean {
  return layout.top.length === 0 && layout.bottom.length === 0 && layout.server.length === 0;
}

export function railLayoutsEqual(left: RailLayout, right: RailLayout): boolean {
  return RAIL_PLACES.every(
    (place) => left[place].length === right[place].length && left[place].every((id, i) => right[place][i] === id),
  );
}

/** Where a button shows with this layout. Without a server menu (`overflow` false) nothing goes there. */
export function railPlaceOf(layout: RailLayout, spec: RailItemSpec, overflow = true): RailPlace {
  if (overflow && layout.server.includes(spec.id)) return "server";
  if (layout.top.includes(spec.id)) return "top";
  if (layout.bottom.includes(spec.id)) return "bottom";
  return spec.zone;
}

/** The buttons in each place, in order. */
export function resolveRailLayout(
  layout: RailLayout,
  items: readonly RailItemSpec[],
  options: { overflow?: boolean } = {},
): ResolvedRail {
  const overflow = options.overflow !== false;
  const byId = new Map(items.map((item) => [item.id, item]));
  const place = (id: string) => {
    const spec = byId.get(id);
    return spec ? railPlaceOf(layout, spec, overflow) : null;
  };
  const server = overflow ? layout.server.filter((id) => byId.has(id)) : [];
  const zone = (name: RailZone): string[] => {
    const shown = (id: string) => place(id) === name && byId.get(id)?.hidden !== true;
    const result = layout[name].filter(shown);
    items.forEach((item, index) => {
      if (!shown(item.id) || result.includes(item.id)) return;
      // Normal place: after the nearest button before it by default, else before the nearest after it.
      for (let before = index - 1; before >= 0; before -= 1) {
        const at = result.indexOf(items[before]?.id ?? "");
        if (at >= 0) {
          result.splice(at + 1, 0, item.id);
          return;
        }
      }
      for (let after = index + 1; after < items.length; after += 1) {
        const at = result.indexOf(items[after]?.id ?? "");
        if (at >= 0) {
          result.splice(at, 0, item.id);
          return;
        }
      }
      result.push(item.id);
    });
    return result;
  };
  return { top: zone("top"), bottom: zone("bottom"), server };
}

/** The saved ids that are not shown now go back next to the saved id they followed. */
function keepHidden(saved: readonly string[], shown: readonly string[], skip: ReadonlySet<string>): string[] {
  const result = [...shown];
  let anchor: string | null = null;
  for (const id of saved) {
    if (result.includes(id)) {
      anchor = id;
      continue;
    }
    if (skip.has(id)) continue;
    const at = anchor === null ? 0 : result.indexOf(anchor) + 1;
    result.splice(at, 0, id);
    anchor = id;
  }
  return result;
}

/**
 * Moves a button to `index` of `place` (the end when left out). `resolved` is what shows now. The new
 * layout names every button that shows, so the others keep their places too.
 */
export function moveRailItem(
  layout: RailLayout,
  resolved: ResolvedRail,
  id: string,
  to: { place: RailPlace; index?: number | undefined },
): RailLayout {
  const next: ResolvedRail = {
    top: resolved.top.filter((other) => other !== id),
    bottom: resolved.bottom.filter((other) => other !== id),
    server: resolved.server.filter((other) => other !== id),
  };
  const list = next[to.place];
  const index = Math.max(0, Math.min(to.index ?? list.length, list.length));
  list.splice(index, 0, id);
  const shown = new Set([...resolved.top, ...resolved.bottom, ...resolved.server, id]);
  return {
    top: keepHidden(layout.top, next.top, shown),
    bottom: keepHidden(layout.bottom, next.bottom, shown),
    server: keepHidden(layout.server, next.server, shown),
  };
}

/** Puts a button back in its normal place on the rail ("Move to rail" with no place given). */
export function restoreRailItem(layout: RailLayout, id: string): RailLayout {
  return {
    top: layout.top.filter((other) => other !== id),
    bottom: layout.bottom.filter((other) => other !== id),
    server: layout.server.filter((other) => other !== id),
  };
}
