import * as AlertDialogPrimitive from "@kobalte/core/alert-dialog";
import * as ComboboxPrimitive from "@kobalte/core/combobox";
import * as ContextMenuPrimitive from "@kobalte/core/context-menu";
import * as DialogPrimitive from "@kobalte/core/dialog";
import * as DropdownMenuPrimitive from "@kobalte/core/dropdown-menu";
import * as ListboxPrimitive from "@kobalte/core/listbox";
import type { PolymorphicProps } from "@kobalte/core/polymorphic";
import * as PopoverPrimitive from "@kobalte/core/popover";
import * as RadioGroupPrimitive from "@kobalte/core/radio-group";
import * as KobalteSelect from "@kobalte/core/select";
import * as TabsPrimitive from "@kobalte/core/tabs";
import * as TooltipPrimitive from "@kobalte/core/tooltip";
import type { JSX, ValidComponent } from "@solidjs/web";
import {
  type Accessor,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  flush,
  merge,
  onCleanup,
  onSettled,
  Show,
  untrack,
  useContext,
} from "solid-js";
import { useMenuMotion } from "./menu-motion";
import { useTypeAheadSpaceGuard } from "./menu-type-ahead";
import { createPresence } from "./presence";
import { createPressedPopupCue } from "./utils";

type OpenChangeHandler = (open: boolean) => void;

function withBaseClass(baseClass: string, className: string | undefined): string {
  return className ? `${baseClass} ${className}` : baseClass;
}

function returnsFromSubmenu(event: FocusEvent): boolean {
  const from = event.relatedTarget;
  const menu = event.currentTarget;
  return (
    event.target instanceof Element &&
    event.target.getAttribute("aria-haspopup") === "true" &&
    from instanceof Node &&
    menu instanceof Node &&
    !menu.contains(from)
  );
}

function focusInWithSettledKey<T>(
  upstream: () => JSX.EventHandlerUnion<T, FocusEvent> | undefined,
): JSX.EventHandler<T, FocusEvent> {
  return (event) => {
    const handler = upstream();
    if (typeof handler === "function") handler(event);
    else if (handler) handler[0](handler[1], event);
    if (returnsFromSubmenu(event)) flush();
  };
}

function focusRestoreHandler(upstream: () => OpenChangeHandler | undefined): OpenChangeHandler {
  let restoreTarget: HTMLElement | null = null;
  return (open) => {
    if (open) {
      restoreTarget = focusedElement();
    } else {
      const openTrigger = Array.from(
        document.querySelectorAll<HTMLElement>('[aria-haspopup][aria-expanded="true"][aria-controls]'),
      ).find((element) => {
        const controlledId = element.getAttribute("aria-controls");
        const controlledElement = controlledId ? document.getElementById(controlledId) : null;
        return controlledElement?.matches('[role="alertdialog"], [role="dialog"], [role="menu"]');
      });
      restoreTarget = openTrigger ?? restoreTarget;
    }
    const focusAtClose = document.activeElement;
    const surfaceOwnedFocus =
      focusAtClose === null ||
      focusAtClose === document.body ||
      focusAtClose === restoreTarget ||
      focusAtClose.closest('[role="dialog"], [role="alertdialog"]') !== null;

    upstream()?.(open);

    if (!open && surfaceOwnedFocus && restoreTarget?.isConnected) {
      const target = restoreTarget;
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          const active = document.activeElement;
          if (active === null || active === document.body || active === focusAtClose) target.focus();
        }),
      );
    }
  };
}

function focusedElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement && document.activeElement !== document.body
    ? document.activeElement
    : null;
}

// Fork (ux sweep): a dialog that a menu item opens finds focus on the menu (its content or item), which is gone
// once the dialog closes. Each menu content maps to the element its menu gives focus back to, so the dialog can
// give focus back there instead of leaving it on <body>.
const menuReturnTargets = new WeakMap<Element, () => HTMLElement | null>();
let lastMenuReturn: (() => HTMLElement | null) | undefined;
/** A menu that just closed (no exit to wait for, as with reduced motion) has already left focus on <body>. */
let recentMenuClose: { target: HTMLElement; at: number } | undefined;
const RECENT_MENU_CLOSE_MS = 300;

/** The element that opened a surface: the menu's own opener when focus is still on a menu. */
export function openerOutsideMenus(element: Element | null): HTMLElement | null {
  if (!(element instanceof HTMLElement) || element === document.body) {
    const recent = recentMenuClose;
    return recent && performance.now() - recent.at < RECENT_MENU_CLOSE_MS && recent.target.isConnected
      ? recent.target
      : null;
  }
  const menu = element.closest('[role="menu"]');
  if (!menu) return element;
  // A submenu has no entry of its own: its root menu closed last.
  const target = (menuReturnTargets.get(menu) ?? lastMenuReturn)?.() ?? null;
  return target?.isConnected && !target.closest('[role="menu"]') ? target : null;
}

/**
 * Gives focus back to whatever opened a dialog when the dialog closes and focus would land on <body>: a dialog
 * opened by state (a menu item, a shortcut) has no Kobalte trigger to go back to.
 */
function createDialogFocusReturn() {
  let opener: HTMLElement | null = null;
  return {
    capture() {
      opener = openerOutsideMenus(document.activeElement);
    },
    restore(content: HTMLElement | undefined) {
      const target = opener;
      if (!target) return;
      const lost = () => {
        const active = document.activeElement;
        return active === null || active === document.body || !active.isConnected || content?.contains(active) === true;
      };
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          if (target.isConnected && !target.closest("[inert]") && lost()) target.focus({ preventScroll: true });
        }),
      );
    },
  };
}

/** The trigger of an open menu (Kobalte sets `aria-controls` on it only while the menu is open). */
function menuTrigger(content: HTMLElement | undefined): HTMLElement | null {
  if (!content?.id) return null;
  return (
    Array.from(document.querySelectorAll<HTMLElement>("[aria-haspopup][aria-controls]")).find(
      (element) => element.getAttribute("aria-controls") === content.id,
    ) ?? null
  );
}

function createMenuFocusRestore(props: { open?: boolean; defaultOpen?: boolean; onOpenChange?: OpenChangeHandler }) {
  let content: HTMLElement | undefined;
  let open = untrack(() => props.open ?? props.defaultOpen ?? false);
  let target = open ? focusedElement() : null;
  let epoch = 0;
  let selection: (() => void) | undefined;
  let handedOff = false;
  let closingTrigger: HTMLElement | null = null;
  const ownsFocus = () => {
    const active = document.activeElement;
    return active === document.body || active === target || (active != null && content?.contains(active) === true);
  };
  const canRestore = (closingEpoch: number) => !open && !handedOff && epoch === closingEpoch && ownsFocus();
  onCleanup(() => {
    epoch++;
    selection = undefined;
  });
  function changeOpen(next: boolean, notify: boolean) {
    if (next !== open) {
      open = next;
      if (next) {
        epoch++;
        selection = undefined;
        handedOff = false;
        target = focusedElement();
        // Fork (ux sweep): a controlled menu hears that it opened after the parent's render, when its content
        // can already hold focus (a click opens on pointerdown). Give focus back to the trigger, not the content.
        if (!target || content?.contains(target)) target = menuTrigger(content) ?? target;
      } else {
        // A controlled menu hears that it closed after the parent's render too, when the trigger has already
        // dropped `aria-controls`: use the trigger seen when the close was asked for.
        target = menuTrigger(content) ?? closingTrigger ?? target;
        if (target) recentMenuClose = { target, at: performance.now() };
      }
      closingTrigger = null;
      if (!next && selection) handedOff = true;
    }
    if (notify) props.onOpenChange?.(next);
    const closingEpoch = epoch;
    if (!next && target?.isConnected) {
      const restoreTarget = target;
      window.requestAnimationFrame(() =>
        window.requestAnimationFrame(() => {
          if (restoreTarget.isConnected && canRestore(closingEpoch)) restoreTarget.focus();
        }),
      );
    }
  }
  createEffect(
    () => props.open,
    (controlled) => {
      if (controlled !== undefined && controlled !== open) changeOpen(controlled, false);
    },
  );
  return {
    setContent: (element: HTMLElement) => {
      content = element;
      const returnTarget = () => target;
      menuReturnTargets.set(element, returnTarget);
      lastMenuReturn = returnTarget;
    },
    canRestoreContent: (element: HTMLElement | undefined) => element === content && !open && !handedOff && ownsFocus(),
    canOpenFocus: () => open && !selection && ownsFocus(),
    selectAfterClose: (action: () => void) => {
      selection ??= action;
    },
    releaseContent(element: HTMLElement | undefined) {
      if (open || content !== element || !selection) return;
      const closingEpoch = epoch;
      const action = selection;
      selection = undefined;
      queueMicrotask(() => {
        if (open || epoch !== closingEpoch) return;
        if (target?.isConnected) target.focus();
        if (!open && epoch === closingEpoch) action();
      });
    },
    onOpenChange: (next: boolean) => {
      if (!next && open) closingTrigger = menuTrigger(content);
      if (props.open !== undefined) props.onOpenChange?.(next);
      else changeOpen(next, true);
    },
  };
}

function PopperExitMotion(props: { panel: () => HTMLElement | undefined }): JSX.Element {
  const attach = useMenuMotion();
  let frame: number | undefined;
  const claim = () => {
    frame = undefined;
    const panel = props.panel();
    if (!panel) return;
    if (!panel.isConnected) {
      frame = window.requestAnimationFrame(claim);
      return;
    }
    if (!panel.parentElement?.closest(".ui-dialog-content")) attach(panel);
  };
  onSettled(() => {
    claim();
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  });
  return undefined;
}

const MenuFocusContext = createContext<ReturnType<typeof createMenuFocusRestore> | null>(null);

type MenuItemAfterCloseProps<T extends ValidComponent = "div"> = PolymorphicProps<
  T,
  DropdownMenuPrimitive.DropdownMenuItemProps<T>
> & {
  onSelectAfterClose?: (() => void) | undefined;
};

function MenuItemAfterClose<T extends ValidComponent = "div">(props: MenuItemAfterCloseProps<T>) {
  const focus = useContext(MenuFocusContext);
  const forwarded = merge(props, {
    onSelectAfterClose: undefined,
    onSelect: () => {
      props.onSelect?.();
      const action = props.onSelectAfterClose;
      if (!action) return;
      if (focus && props.closeOnSelect !== false) focus.selectAfterClose(action);
      else action();
    },
  });
  return <DropdownMenuPrimitive.Item<T> data-cuelume-tap="" {...forwarded} />;
}

function SelectRootAdapter<Option, OptGroup = never, T extends ValidComponent = "div">(
  props: PolymorphicProps<T, KobalteSelect.SelectRootProps<Option, OptGroup, T>>,
) {
  return KobalteSelect.Root<Option, OptGroup, T>(props);
}

function ComboboxRootAdapter<Option, OptGroup = never, T extends ValidComponent = "div">(
  props: PolymorphicProps<T, ComboboxPrimitive.ComboboxRootProps<Option, OptGroup, T>>,
) {
  return ComboboxPrimitive.Root<Option, OptGroup, T>(props);
}

function ListboxRootAdapter<Option, OptGroup = never, T extends ValidComponent = "ul">(
  props: PolymorphicProps<T, ListboxPrimitive.ListboxRootProps<Option, OptGroup, T>>,
) {
  return ListboxPrimitive.Root<Option, OptGroup, T>(props);
}

interface DialogApi {
  Root: typeof DialogPrimitive.Root;
  Portal: typeof DialogPrimitive.Portal;
  Trigger: typeof DialogPrimitive.Trigger;
  Overlay: typeof DialogPrimitive.Overlay;
  Content: typeof DialogPrimitive.Content;
  Title: typeof DialogPrimitive.Title;
  Description: typeof DialogPrimitive.Description;
  CloseButton: typeof DialogPrimitive.CloseButton;
}

export function dialogOpen(): boolean {
  return document.querySelector(".ui-dialog-content:not([data-closed])") !== null;
}

interface DialogExit {
  ref: (element: HTMLElement) => void;
  closing: () => boolean;
}

const DialogExitContext = createContext<DialogExit | null>(null);

interface DialogHold {
  open: () => boolean;
  settled: (present: boolean) => void;
}

const DialogHoldContext = createContext<DialogHold | null>(null);

/**
 * Fork (ux sweep): `<Show>` for a dialog that renders `open` and is removed by its parent to close it. It keeps
 * the dialog mounted, closed, until its exit has played, so the dialog slides out instead of vanishing.
 */
export function DialogHold<T>(props: {
  when: T | undefined | null | false;
  children: (value: Accessor<NonNullable<T>>) => JSX.Element;
}): JSX.Element {
  const shown = () => Boolean(props.when);
  const value = createMemo<T | undefined | null | false>((previous) => props.when || previous);
  const [mounted, setMounted] = createSignal(untrack(shown));
  createEffect(shown, (now) => {
    if (now) setMounted(true);
  });
  const hold: DialogHold = {
    open: shown,
    settled: (present) => {
      if (!present && !untrack(shown)) setMounted(false);
    },
  };
  return (
    <DialogHoldContext value={hold}>
      <Show when={mounted() ? value() : undefined}>{(held) => props.children(held)}</Show>
    </DialogHoldContext>
  );
}

function createDialogExit(props: {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  forceMount?: boolean | undefined;
  onOpenChange?: OpenChangeHandler | undefined;
}) {
  const hold = useContext(DialogHoldContext);
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(untrack(() => props.defaultOpen ?? false));
  const open = () => (hold === null || hold.open()) && (props.open ?? uncontrolledOpen());
  const presence = createPresence(open);
  if (hold) createEffect(presence.present, (present) => hold.settled(present));
  return {
    exit: { ref: presence.ref, closing: () => presence.phase() === "closed" } satisfies DialogExit,
    // Always a boolean: an uncontrolled dialog is driven by its own signal, which onOpenChange keeps in step.
    open,
    forceMount: () => props.forceMount || presence.present(),
    onOpenChange: focusRestoreHandler(() => (next: boolean) => {
      if (props.open === undefined) setUncontrolledOpen(next);
      props.onOpenChange?.(next);
    }),
  };
}

const [mountedDialogs, setMountedDialogs] = createSignal(0);

export const dialogShown = () => mountedDialogs() > 0;

function countMountedDialog() {
  onSettled(() => {
    setMountedDialogs((count) => count + 1);
    return () => setMountedDialogs((count) => count - 1);
  });
}

export const Dialog: DialogApi = {
  Root: (props) => {
    const exit = createDialogExit(props);
    return (
      <DialogExitContext value={exit.exit}>
        <DialogPrimitive.Root
          {...props}
          open={exit.open()}
          forceMount={exit.forceMount()}
          onOpenChange={exit.onOpenChange}
        />
      </DialogExitContext>
    );
  },
  Portal: (props) => <DialogPrimitive.Portal {...props} />,
  Trigger: (props) => <DialogPrimitive.Trigger data-cuelume-open="" {...props} />,
  Overlay: (props) => <DialogPrimitive.Overlay {...props} class={withBaseClass("ui-dialog-overlay", props.class)} />,
  Content: (props) => {
    countMountedDialog();
    const exit = useContext(DialogExitContext);
    const focusReturn = createDialogFocusReturn();
    let content: HTMLElement | undefined;
    return (
      <DialogPrimitive.Content
        {...props}
        ref={[props.ref, exit?.ref, (element: HTMLElement) => (content = element)]}
        inert={exit?.closing() || undefined}
        class={withBaseClass("ui-dialog-content", props.class)}
        onOpenAutoFocus={(event) => {
          focusReturn.capture();
          props.onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={(event) => {
          props.onCloseAutoFocus?.(event);
          focusReturn.restore(content);
        }}
        onInteractOutside={(event) => {
          props.onInteractOutside?.(event);
          const target = event.detail.originalEvent.target;
          if (target instanceof Element && target.closest("[data-kb-top-layer]")) event.preventDefault();
        }}
      />
    );
  },
  Title: (props) => <DialogPrimitive.Title {...props} />,
  Description: (props) => <DialogPrimitive.Description {...props} />,
  CloseButton: (props) => <DialogPrimitive.CloseButton data-cuelume-close="" {...props} />,
};

interface AlertDialogApi {
  Root: typeof AlertDialogPrimitive.Root;
  Portal: typeof AlertDialogPrimitive.Portal;
  Trigger: typeof AlertDialogPrimitive.Trigger;
  Overlay: typeof AlertDialogPrimitive.Overlay;
  Content: typeof AlertDialogPrimitive.Content;
  Title: typeof AlertDialogPrimitive.Title;
  Description: typeof AlertDialogPrimitive.Description;
  CloseButton: typeof AlertDialogPrimitive.CloseButton;
}

export const AlertDialog: AlertDialogApi = {
  Root: (props) => {
    const exit = createDialogExit(props);
    return (
      <DialogExitContext value={exit.exit}>
        <AlertDialogPrimitive.Root
          {...props}
          open={exit.open()}
          forceMount={exit.forceMount()}
          onOpenChange={exit.onOpenChange}
        />
      </DialogExitContext>
    );
  },
  Portal: (props) => <AlertDialogPrimitive.Portal {...props} />,
  Trigger: (props) => <AlertDialogPrimitive.Trigger data-cuelume-open="" {...props} />,
  Overlay: (props) => (
    <AlertDialogPrimitive.Overlay {...props} class={withBaseClass("ui-dialog-overlay", props.class)} />
  ),
  Content: (props) => {
    countMountedDialog();
    const exit = useContext(DialogExitContext);
    const focusReturn = createDialogFocusReturn();
    let content: HTMLElement | undefined;
    return (
      <AlertDialogPrimitive.Content
        {...props}
        ref={[props.ref, exit?.ref, (element: HTMLElement) => (content = element)]}
        inert={exit?.closing() || undefined}
        class={withBaseClass("ui-dialog-content", props.class)}
        onOpenAutoFocus={(event) => {
          focusReturn.capture();
          props.onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={(event) => {
          props.onCloseAutoFocus?.(event);
          focusReturn.restore(content);
        }}
      />
    );
  },
  Title: (props) => <AlertDialogPrimitive.Title {...props} />,
  Description: (props) => <AlertDialogPrimitive.Description {...props} />,
  CloseButton: (props) => <AlertDialogPrimitive.CloseButton data-cuelume-close="" {...props} />,
};

interface DropdownMenuApi {
  Root: typeof DropdownMenuPrimitive.Root;
  Portal: typeof DropdownMenuPrimitive.Portal;
  Trigger: typeof DropdownMenuPrimitive.Trigger;
  Content: typeof DropdownMenuPrimitive.Content;
  Sub: typeof DropdownMenuPrimitive.Sub;
  SubTrigger: typeof DropdownMenuPrimitive.SubTrigger;
  SubContent: typeof DropdownMenuPrimitive.SubContent;
  Item: typeof MenuItemAfterClose;
  CheckboxItem: typeof DropdownMenuPrimitive.CheckboxItem;
  RadioGroup: typeof DropdownMenuPrimitive.RadioGroup;
  RadioItem: typeof DropdownMenuPrimitive.RadioItem;
  Separator: typeof DropdownMenuPrimitive.Separator;
}

export const DropdownMenu: DropdownMenuApi = {
  Root: (props) => {
    const focus = createMenuFocusRestore(props);
    return (
      <MenuFocusContext value={focus}>
        <DropdownMenuPrimitive.Root {...props} onOpenChange={focus.onOpenChange} />
      </MenuFocusContext>
    );
  },
  Portal: (props) => <DropdownMenuPrimitive.Portal {...props} />,
  Trigger: (props) => {
    const press = createPressedPopupCue();
    return (
      <DropdownMenuPrimitive.Trigger
        data-cuelume-open={press.cue()}
        data-cuelume-emphasis="subtle"
        {...props}
        ref={[props.ref, press.ref]}
      />
    );
  },
  Content: (props) => {
    const motion = useMenuMotion();
    const typeAheadSpace = useTypeAheadSpaceGuard();
    const focus = useContext(MenuFocusContext);
    let content: HTMLElement | undefined;
    onCleanup(() => focus?.releaseContent(content));
    return (
      <DropdownMenuPrimitive.Content
        data-kb-top-layer=""
        {...props}
        onFocusIn={focusInWithSettledKey(() => props.onFocusIn)}
        ref={[
          props.ref,
          motion,
          typeAheadSpace,
          (element) => {
            content = element;
            focus?.setContent(element);
          },
        ]}
        onOpenAutoFocus={(event) => {
          props.onOpenAutoFocus?.(event);
          if (focus && !focus.canOpenFocus()) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          props.onCloseAutoFocus?.(event);
          if (focus && !focus.canRestoreContent(content)) event.preventDefault();
        }}
        class={withBaseClass("ui-action-menu", props.class)}
      />
    );
  },
  Sub: (props) => <DropdownMenuPrimitive.Sub overlap {...props} />,
  SubTrigger: DropdownMenuPrimitive.SubTrigger,
  SubContent: (props) => {
    const motion = useMenuMotion();
    const typeAheadSpace = useTypeAheadSpaceGuard();
    return (
      <DropdownMenuPrimitive.SubContent
        data-kb-top-layer=""
        {...props}
        onFocusIn={focusInWithSettledKey(() => props.onFocusIn)}
        ref={[props.ref, motion, typeAheadSpace]}
      />
    );
  },
  Item: MenuItemAfterClose,
  CheckboxItem: (props) => <DropdownMenuPrimitive.CheckboxItem data-cuelume-toggle="" {...props} />,
  RadioGroup: (props) => <DropdownMenuPrimitive.RadioGroup {...props} />,
  RadioItem: (props) => <DropdownMenuPrimitive.RadioItem data-cuelume-select="" {...props} />,
  Separator: (props) => <DropdownMenuPrimitive.Separator {...props} />,
};

interface ContextMenuApi {
  Root: typeof ContextMenuPrimitive.Root;
  Portal: typeof ContextMenuPrimitive.Portal;
  Trigger: typeof ContextMenuPrimitive.Trigger;
  Content: typeof ContextMenuPrimitive.Content;
  Sub: typeof ContextMenuPrimitive.Sub;
  SubTrigger: typeof ContextMenuPrimitive.SubTrigger;
  SubContent: typeof ContextMenuPrimitive.SubContent;
  Item: typeof MenuItemAfterClose;
  RadioGroup: typeof ContextMenuPrimitive.RadioGroup;
  RadioItem: typeof ContextMenuPrimitive.RadioItem;
  Separator: typeof ContextMenuPrimitive.Separator;
}

export const ContextMenu: ContextMenuApi = {
  Root: (props) => {
    const focus = createMenuFocusRestore(props);
    return (
      <MenuFocusContext value={focus}>
        <ContextMenuPrimitive.Root {...props} onOpenChange={focus.onOpenChange} />
      </MenuFocusContext>
    );
  },
  Portal: (props) => <ContextMenuPrimitive.Portal {...props} />,
  Trigger: (props) => <ContextMenuPrimitive.Trigger {...props} />,
  Content: (props) => {
    const motion = useMenuMotion();
    const typeAheadSpace = useTypeAheadSpaceGuard();
    const focus = useContext(MenuFocusContext);
    let content: HTMLElement | undefined;
    onCleanup(() => focus?.releaseContent(content));
    return (
      <ContextMenuPrimitive.Content
        data-kb-top-layer=""
        {...props}
        onFocusIn={focusInWithSettledKey(() => props.onFocusIn)}
        ref={[
          props.ref,
          motion,
          typeAheadSpace,
          (element) => {
            content = element;
            focus?.setContent(element);
          },
        ]}
        onOpenAutoFocus={(event) => {
          props.onOpenAutoFocus?.(event);
          if (focus && !focus.canOpenFocus()) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          props.onCloseAutoFocus?.(event);
          if (focus && !focus.canRestoreContent(content)) event.preventDefault();
        }}
        class={withBaseClass("ui-action-menu", props.class)}
      />
    );
  },
  Sub: (props) => <ContextMenuPrimitive.Sub overlap {...props} />,
  SubTrigger: ContextMenuPrimitive.SubTrigger,
  SubContent: (props) => {
    const motion = useMenuMotion();
    const typeAheadSpace = useTypeAheadSpaceGuard();
    return (
      <ContextMenuPrimitive.SubContent
        data-kb-top-layer=""
        {...props}
        onFocusIn={focusInWithSettledKey(() => props.onFocusIn)}
        ref={[props.ref, motion, typeAheadSpace]}
      />
    );
  },
  Item: MenuItemAfterClose,
  RadioGroup: (props) => <ContextMenuPrimitive.RadioGroup {...props} />,
  RadioItem: (props) => <ContextMenuPrimitive.RadioItem data-cuelume-select="" {...props} />,
  Separator: (props) => <ContextMenuPrimitive.Separator {...props} />,
};

interface PopoverApi {
  Root: typeof PopoverPrimitive.Root;
  Portal: typeof PopoverPrimitive.Portal;
  Trigger: typeof PopoverPrimitive.Trigger;
  Content: typeof PopoverPrimitive.Content;
  Title: typeof PopoverPrimitive.Title;
  Description: typeof PopoverPrimitive.Description;
  CloseButton: typeof PopoverPrimitive.CloseButton;
}

export const Popover: PopoverApi = {
  Root: (props) => <PopoverPrimitive.Root {...props} onOpenChange={focusRestoreHandler(() => props.onOpenChange)} />,
  Portal: (props) => <PopoverPrimitive.Portal {...props} />,
  Trigger: (props) => {
    const context = PopoverPrimitive.usePopoverContext();
    return (
      <PopoverPrimitive.Trigger
        data-cuelume-open={context.isOpen() ? "close" : ""}
        data-cuelume-emphasis="subtle"
        {...props}
      />
    );
  },
  Content: (props) => {
    let panel: HTMLElement | undefined;
    return (
      <PopoverPrimitive.Content {...props} ref={[props.ref, (element: HTMLElement) => (panel = element)]}>
        <PopperExitMotion panel={() => panel} />
        {props.children}
      </PopoverPrimitive.Content>
    );
  },
  Title: (props) => <PopoverPrimitive.Title {...props} />,
  Description: (props) => <PopoverPrimitive.Description {...props} />,
  CloseButton: (props) => (
    <PopoverPrimitive.CloseButton data-cuelume-close="" data-cuelume-emphasis="subtle" {...props} />
  ),
};

interface TooltipApi {
  Root: typeof TooltipPrimitive.Root;
  Portal: typeof TooltipPrimitive.Portal;
  Trigger: typeof TooltipPrimitive.Trigger;
  Content: typeof TooltipPrimitive.Content;
}

export const Tooltip: TooltipApi = {
  Root: (props) => <TooltipPrimitive.Root {...props} />,
  Portal: (props) => <TooltipPrimitive.Portal {...props} />,
  Trigger: (props) => <TooltipPrimitive.Trigger {...props} />,
  Content: (props) => {
    let panel: HTMLElement | undefined;
    return (
      <TooltipPrimitive.Content {...props} ref={[props.ref, (element: HTMLElement) => (panel = element)]}>
        <PopperExitMotion panel={() => panel} />
        {props.children}
      </TooltipPrimitive.Content>
    );
  },
};

interface TabsApi {
  Root: typeof TabsPrimitive.Root;
  List: typeof TabsPrimitive.List;
  Trigger: typeof TabsPrimitive.Trigger;
  Content: typeof TabsPrimitive.Content;
  Indicator: typeof TabsPrimitive.Indicator;
}

export const Tabs: TabsApi = {
  Root: (props) => <TabsPrimitive.Root {...props} />,
  List: (props) => <TabsPrimitive.List {...props} />,
  Trigger: (props) => <TabsPrimitive.Trigger data-cuelume-select="" {...props} />,
  Content: (props) => <TabsPrimitive.Content {...props} />,
  Indicator: (props) => <TabsPrimitive.Indicator {...props} />,
};

interface RadioGroupApi {
  Root: typeof RadioGroupPrimitive.Root;
  Label: typeof RadioGroupPrimitive.Label;
  Description: typeof RadioGroupPrimitive.Description;
  ErrorMessage: typeof RadioGroupPrimitive.ErrorMessage;
  Item: typeof RadioGroupPrimitive.Item;
  ItemInput: typeof RadioGroupPrimitive.ItemInput;
  ItemControl: typeof RadioGroupPrimitive.ItemControl;
  ItemIndicator: typeof RadioGroupPrimitive.ItemIndicator;
  ItemLabel: typeof RadioGroupPrimitive.ItemLabel;
  ItemDescription: typeof RadioGroupPrimitive.ItemDescription;
}

export const RadioGroup: RadioGroupApi = {
  Root: (props) => <RadioGroupPrimitive.Root {...props} />,
  Label: (props) => <RadioGroupPrimitive.Label {...props} />,
  Description: (props) => <RadioGroupPrimitive.Description {...props} />,
  ErrorMessage: (props) => <RadioGroupPrimitive.ErrorMessage {...props} />,
  Item: (props) => <RadioGroupPrimitive.Item {...props} />,
  ItemInput: (props) => <RadioGroupPrimitive.ItemInput {...props} />,
  ItemControl: (props) => <RadioGroupPrimitive.ItemControl {...props} />,
  ItemIndicator: (props) => <RadioGroupPrimitive.ItemIndicator {...props} />,
  ItemLabel: (props) => <RadioGroupPrimitive.ItemLabel {...props} />,
  ItemDescription: (props) => <RadioGroupPrimitive.ItemDescription {...props} />,
};

interface SelectPrimitiveApi {
  Root: typeof KobalteSelect.Root;
  Label: typeof KobalteSelect.Label;
  Description: typeof KobalteSelect.Description;
  ErrorMessage: typeof KobalteSelect.ErrorMessage;
  Trigger: typeof KobalteSelect.Trigger;
  Value: typeof KobalteSelect.Value;
  HiddenSelect: typeof KobalteSelect.HiddenSelect;
  Portal: typeof KobalteSelect.Portal;
  Content: typeof KobalteSelect.Content;
  Listbox: typeof KobalteSelect.Listbox;
  Item: typeof KobalteSelect.Item;
  ItemLabel: typeof KobalteSelect.ItemLabel;
  ItemIndicator: typeof KobalteSelect.ItemIndicator;
}

export const SelectPrimitive: SelectPrimitiveApi = {
  Root: SelectRootAdapter,
  Label: (props) => <KobalteSelect.Label {...props} />,
  Description: (props) => <KobalteSelect.Description {...props} />,
  ErrorMessage: (props) => <KobalteSelect.ErrorMessage {...props} />,
  Trigger: (props) => {
    const press = createPressedPopupCue();
    return (
      <KobalteSelect.Trigger
        data-cuelume-open={press.cue()}
        data-cuelume-emphasis="subtle"
        {...props}
        ref={[props.ref, press.ref]}
      />
    );
  },
  Value: (props) => <KobalteSelect.Value {...props} />,
  HiddenSelect: (props) => <KobalteSelect.HiddenSelect {...props} />,
  Portal: (props) => <KobalteSelect.Portal {...props} />,
  Content: (props) => {
    let panel: HTMLElement | undefined;
    return (
      <KobalteSelect.Content {...props} ref={[props.ref, (element: HTMLElement) => (panel = element)]}>
        <PopperExitMotion panel={() => panel} />
        {props.children}
      </KobalteSelect.Content>
    );
  },
  Listbox: (props) => <KobalteSelect.Listbox {...props} />,
  Item: (props) => <KobalteSelect.Item data-cuelume-select="" {...props} />,
  ItemLabel: (props) => <KobalteSelect.ItemLabel {...props} />,
  ItemIndicator: (props) => <KobalteSelect.ItemIndicator {...props} />,
};

interface ComboboxApi {
  Root: typeof ComboboxPrimitive.Root;
  Label: typeof ComboboxPrimitive.Label;
  Description: typeof ComboboxPrimitive.Description;
  ErrorMessage: typeof ComboboxPrimitive.ErrorMessage;
  Control: typeof ComboboxPrimitive.Control;
  Input: typeof ComboboxPrimitive.Input;
  Trigger: typeof ComboboxPrimitive.Trigger;
  HiddenSelect: typeof ComboboxPrimitive.HiddenSelect;
  Portal: typeof ComboboxPrimitive.Portal;
  Content: typeof ComboboxPrimitive.Content;
  Listbox: typeof ComboboxPrimitive.Listbox;
  Item: typeof ComboboxPrimitive.Item;
  ItemLabel: typeof ComboboxPrimitive.ItemLabel;
  ItemIndicator: typeof ComboboxPrimitive.ItemIndicator;
  Section: typeof ComboboxPrimitive.Section;
}

export const Combobox: ComboboxApi = {
  Root: ComboboxRootAdapter,
  Label: (props) => <ComboboxPrimitive.Label {...props} />,
  Description: (props) => <ComboboxPrimitive.Description {...props} />,
  ErrorMessage: (props) => <ComboboxPrimitive.ErrorMessage {...props} />,
  Control: (props) => <ComboboxPrimitive.Control {...props} />,
  Input: (props) => <ComboboxPrimitive.Input data-cuelume-type="" {...props} />,
  Trigger: (props) => {
    const press = createPressedPopupCue();
    return (
      <ComboboxPrimitive.Trigger
        data-cuelume-open={press.cue()}
        data-cuelume-emphasis="subtle"
        {...props}
        ref={[props.ref, press.ref]}
      />
    );
  },
  HiddenSelect: (props) => <ComboboxPrimitive.HiddenSelect {...props} />,
  Portal: (props) => <ComboboxPrimitive.Portal {...props} />,
  Content: (props) => {
    let panel: HTMLElement | undefined;
    return (
      <ComboboxPrimitive.Content {...props} ref={[props.ref, (element: HTMLElement) => (panel = element)]}>
        <PopperExitMotion panel={() => panel} />
        {props.children}
      </ComboboxPrimitive.Content>
    );
  },
  Listbox: (props) => <ComboboxPrimitive.Listbox {...props} />,
  Item: (props) => <ComboboxPrimitive.Item data-cuelume-select="" {...props} />,
  ItemLabel: (props) => <ComboboxPrimitive.ItemLabel {...props} />,
  ItemIndicator: (props) => <ComboboxPrimitive.ItemIndicator {...props} />,
  Section: (props) => <ComboboxPrimitive.Section {...props} />,
};

interface ListboxApi {
  Root: typeof ListboxPrimitive.Root;
  Item: typeof ListboxPrimitive.Item;
  ItemLabel: typeof ListboxPrimitive.ItemLabel;
  ItemDescription: typeof ListboxPrimitive.ItemDescription;
  ItemIndicator: typeof ListboxPrimitive.ItemIndicator;
  Section: typeof ListboxPrimitive.Section;
}

export const Listbox: ListboxApi = {
  Root: ListboxRootAdapter,
  Item: (props) => <ListboxPrimitive.Item data-cuelume-select="" {...props} />,
  ItemLabel: (props) => <ListboxPrimitive.ItemLabel {...props} />,
  ItemDescription: (props) => <ListboxPrimitive.ItemDescription {...props} />,
  ItemIndicator: (props) => <ListboxPrimitive.ItemIndicator {...props} />,
  Section: (props) => <ListboxPrimitive.Section {...props} />,
};
