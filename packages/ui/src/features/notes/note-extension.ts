/**
 * Fork (WP-MAGIC): what a feature adds to one open note beyond line decorations. Magic Lines ✦ uses it for its
 * answer gutter (decorators), the totals and ✦ badges in the badge row, a "Magic Lines…" entry in the dashed `+`
 * menu, and its popovers (the answer editor, the setup sheet). The notes package knows nothing more about it.
 */
import type { PlannerNote } from "@openbot/contracts/planner";
import type { JSX } from "@solidjs/web";
import type { MenuItem } from "./NoteMenus";
import type { NoteLineDecorator } from "./note-line-decorations";

export interface NoteExtension {
  decorators: readonly NoteLineDecorator[];
  /** Badges before the dashed `+` of the note's badge row. */
  badges?: (() => JSX.Element) | undefined;
  /** Entries in the dashed `+` menu. */
  plusItems?: (() => MenuItem[]) | undefined;
  /** Popovers and sheets, rendered once next to the editor. */
  layer?: (() => JSX.Element) | undefined;
  /** A class on the editor (a reserved answer gutter). */
  editorClass?: (() => string) | undefined;
}

export interface NoteExtensionContext {
  /** The open note, or null while a day or task note is not made yet. */
  note: () => PlannerNote | null;
  /** The badge row's dashed `+`, for popovers that open from the `+` menu. */
  plusAnchor?: (() => HTMLElement | undefined) | undefined;
}

/** Called once per open note (in its reactive owner: its cleanups run when the note closes). */
export type NoteExtensionFactory = (context: NoteExtensionContext) => NoteExtension;
