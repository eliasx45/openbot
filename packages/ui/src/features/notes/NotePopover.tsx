/**
 * Fork (WP-NOTES): the notes editor's popovers, on WP-MOTION's `AnchoredPopover` (REPORT §3b #4: grows from its
 * tip, scale 0.5 → 1 in 100 ms, opacity 0.35 → 1 in 67 ms, no overshoot; flips above when there is no room;
 * closes at once; filtering snaps the height). A caret picker (`/`, `@`, `#`) keeps the focus in the editor.
 */
import type { JSX } from "@solidjs/web";
import { AnchoredPopover } from "../../planner-motion/AnchoredPopover";

export interface PopoverAnchor {
  left: number;
  top: number;
  bottom: number;
}

export function NotePopover(props: {
  anchor: PopoverAnchor;
  class?: string | undefined;
  label: string;
  onClose: () => void;
  children: JSX.Element;
  /** Keep the focus where it is: the caret menus type on in the editor. */
  keepFocus?: boolean | undefined;
}) {
  return (
    <AnchoredPopover
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      getAnchorRect={() => ({
        x: props.anchor.left,
        y: props.anchor.top,
        width: 0,
        height: props.anchor.bottom - props.anchor.top,
      })}
      placement="bottom-start"
      tail={false}
      keepFocus={props.keepFocus ?? false}
      label={props.label}
      class={`note-popover ${props.class ?? ""}`}
    >
      {props.children}
    </AnchoredPopover>
  );
}
