// Fork (docs/fork/FEATURES.md, WP-UNDO): ⌘Z and ⇧⌘Z everywhere, and Edit › Undo / Redo from the macOS menu.
//
// A text field or editor undoes its typing first: while it has something to undo, the key goes to it (on
// macOS the Edit menu's Undo does that). When it has nothing left, or nothing text is focused, the planner and
// Collections steps are undone. Page-local undo (a note's editor, the workflow canvas) runs first: it marks the
// key handled. A menu click is replayed as the key on the focused element, so editors with their own history
// and page-local handlers get menu clicks too; a plain text field then gets execCommand.

type EditCommand = "undo" | "redo";

const TEXT_TARGET =
  "input:not([type='checkbox']):not([type='radio']):not([type='button']), textarea, [contenteditable='true'], [contenteditable='']";

/** The focused text field or editor, if the event or the focus is in one. */
function editableTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target.isContentEditable) return target;
  return target.closest<HTMLElement>(TEXT_TARGET);
}

/** True when the browser has typing to undo (or redo) in the focused field. */
function textCanUndo(command: EditCommand, doc: Document = document): boolean {
  try {
    return doc.queryCommandEnabled(command);
  } catch {
    return true;
  }
}

function isUndoKey(event: KeyboardEvent): EditCommand | null {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.isComposing) return null;
  const key = event.key.toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  if (key === "y" && event.ctrlKey && !event.metaKey) return "redo";
  return null;
}

/** Menus and alerts own their keys; the History popover does not. */
function insideBlockingOverlay(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[role=menu], [role=alertdialog], [role=listbox]") !== null;
}

export interface UndoKeysOptions {
  /** Whether app undo takes this key (the planner preview, or a planner card has the focus). Off: native. */
  enabled: (target: EventTarget | null) => boolean;
  run: (command: EditCommand) => void;
  onMenuCommand?: (listener: (command: EditCommand) => void) => () => void;
  target?: Window;
}

/** Installs the key handler and the menu bridge. Returns the cleanup. */
export function installUndoKeys(options: UndoKeysOptions): () => void {
  const win = options.target ?? window;
  const doc = win.document;
  let handledAt = 0;
  let handledCommand: EditCommand | null = null;
  let replaying = false;
  const onKeyDown = (event: KeyboardEvent) => {
    const command = isUndoKey(event);
    if (!command) return;
    // Handled before us (a note's editor, the workflow canvas): if the host also sends the menu item for this
    // key, that menu command must not undo a second time.
    if (event.defaultPrevented) {
      if (!replaying) {
        handledAt = Date.now();
        handledCommand = command;
      }
      return;
    }
    if (!options.enabled(event.target)) return;
    if (insideBlockingOverlay(event.target)) return;
    if (editableTarget(event.target) && textCanUndo(command, doc)) return;
    event.preventDefault();
    if (!replaying) {
      handledAt = Date.now();
      handledCommand = command;
    }
    options.run(command);
  };
  win.addEventListener("keydown", onKeyDown);
  const stopMenu = options.onMenuCommand?.((command) => {
    // The key press that triggered this menu item was already handled (some hosts send both).
    if (command === handledCommand && Date.now() - handledAt < 250) return;
    const active = doc.activeElement instanceof HTMLElement ? doc.activeElement : doc.body;
    // The key first: an editor with its own history (a note's ProseMirror) or the workflow canvas takes it,
    // else our handler undoes the app's step, unless a text field has typing to undo (then execCommand).
    const mac = /Mac/u.test(win.navigator.platform);
    const replay = new KeyboardEvent("keydown", {
      key: "z",
      code: "KeyZ",
      metaKey: mac,
      ctrlKey: !mac,
      shiftKey: command === "redo",
      bubbles: true,
      cancelable: true,
    });
    replaying = true;
    const handled = !active.dispatchEvent(replay);
    replaying = false;
    if (!handled && editableTarget(active)) doc.execCommand(command);
  });
  return () => {
    win.removeEventListener("keydown", onKeyDown);
    stopMenu?.();
  };
}
