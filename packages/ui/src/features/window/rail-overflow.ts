/**
 * Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): what the page rail hands to
 * the server menu (the popup of the server button at the bottom of the rail) and to the Help menu.
 */
import type { JSX } from "@solidjs/web";
import { createContext, useContext } from "solid-js";

/** A rail button that shows as a row in the server menu. */
export interface RailOverflowRow {
  id: string;
  label: string;
  icon: (className: string) => JSX.Element;
  /** The button has a badge (a notice, a low limit): the row and the server button show a dot. */
  badge: boolean;
  /** What the badge says, for the server button's spoken name (else the label). */
  notice?: string | undefined;
  /** Short text at the end of the row (credits left). */
  trailing?: string | undefined;
  /** Opens the button's page; `anchor` is the server button. */
  open?: ((anchor: HTMLElement) => void) | undefined;
  /** A button that opens a menu (Help) shows that menu as a submenu of the row. */
  submenu?: RailSubmenu | undefined;
}

export interface RailSubmenu {
  /** The submenu's items, made with `DropdownMenu` parts or custom panel content. */
  items: () => JSX.Element;
  onOpen?: (() => void) | undefined;
  /** Called on both open and close (e.g. to speed up live polling while open). */
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Optional class override for `DropdownMenu.SubContent`. */
  contentClass?: string | undefined;
}

export interface RailOverflowHost {
  trigger: () => HTMLElement | undefined;
  /** The list of rows in the open menu, or undefined when the menu is closed. */
  list: () => HTMLElement | undefined;
  close: () => void;
}

export interface RailOverflow {
  rows: () => readonly RailOverflowRow[];
  /** A moved button has a badge. */
  badge: () => boolean;
  /** A dragged rail button is over the server button. */
  dropActive: () => boolean;
  /** Counts the buttons the server button received; each new value plays its pulse once. */
  received: () => number;
  /** The row being dragged out of the menu. */
  draggingRow: () => string | null;
  /** How far a row slides while another row is dragged past it. */
  rowOffset: (id: string) => number;
  registerHost: (host: RailOverflowHost) => () => void;
  rowPointerDown: (event: PointerEvent, id: string, row: HTMLElement) => void;
  moveToRail: (id: string) => void;
  moveToRailLabel: (row: RailOverflowRow) => string;
}

const RailOverflowContext = createContext<RailOverflow | null>(null);

export const RailOverflowProvider = RailOverflowContext;

/** The rail's server menu part, or null outside a page rail. */
export function useRailOverflow(): RailOverflow | null {
  return useContext(RailOverflowContext);
}

/**
 * A rail button that renders its own menu (Help) is "parked" while it is in the server menu: it shows
 * no button and gives its menu items to the server menu instead.
 */
export interface RailParked {
  setSubmenu: (submenu: RailSubmenu | null) => void;
}

const RailParkedContext = createContext<RailParked | null>(null);

export const RailParkedProvider = RailParkedContext;

export function useRailParked(): RailParked | null {
  return useContext(RailParkedContext);
}
