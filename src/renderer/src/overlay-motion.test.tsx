import { ConfirmDialog, Dialog, DialogHold, dialogOpen } from "@openbot/ui";
import { ChatVisual } from "@openbot/ui/features/conversation/ChatVisual";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface PendingExit {
  finish: () => void;
}

const exits: PendingExit[] = [];
let exitSelector = "";

function exitAnimation(): Animation {
  let finish = () => {};
  const finished = new Promise<Animation>((resolve) => {
    finish = () => resolve(animation);
  });
  const double = { currentTime: 0, finished, effect: { getComputedTiming: () => ({ endTime: 150 }) } };
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: a test double with the Animation members Presence reads.
  const animation = double as unknown as Animation;
  exits.push({ finish });
  return animation;
}

const originalGetAnimations = HTMLElement.prototype.getAnimations;

beforeEach(() => {
  exits.length = 0;
  HTMLElement.prototype.getAnimations = function getAnimations(this: HTMLElement) {
    return exitSelector && this.matches(exitSelector) ? [exitAnimation()] : [];
  };
});

afterEach(() => {
  HTMLElement.prototype.getAnimations = originalGetAnimations;
  exitSelector = "";
  vi.unstubAllGlobals();
});

function finishExits(): void {
  for (const exit of exits.splice(0)) exit.finish();
}

function contents(): HTMLElement[] {
  return [
    ...screen.queryAllByRole("dialog", { hidden: true }),
    ...screen.queryAllByRole("alertdialog", { hidden: true }),
  ];
}

function TestDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay>
          <Dialog.Content aria-label="Test dialog">
            <Dialog.Title>Test dialog</Dialog.Title>
            <button type="button">Inside</button>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function renderDialog() {
  const [open, setOpen] = createSignal(false);
  render(() => (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <TestDialog open={open()} onOpenChange={setOpen} />
    </>
  ));
  const trigger = screen.getByRole("button", { name: "Open" });
  return { trigger, setOpen };
}

describe("Dialog exit", () => {
  it("keeps the closed dialog inert until its exit ends, then unmounts and gives focus back", async () => {
    exitSelector = '.ui-dialog-content[data-presence="closed"]';
    const { trigger } = renderDialog();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveAttribute("data-presence", "open");
    expect(dialogOpen()).toBe(true);

    // Frames run on demand, so the exit (read by Presence in the next frame) ends before the focus
    // restore (two frames after the close), in every run.
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => expect(dialog).toHaveAttribute("data-presence", "closed"));
    expect(dialog.isConnected).toBe(true);
    expect(dialog).toHaveAttribute("inert");
    expect(dialogOpen()).toBe(false);

    vi.advanceTimersToNextFrame();
    expect(exits.length).toBeGreaterThan(0);
    finishExits();
    await waitFor(() => expect(contents()).toHaveLength(0));
    vi.advanceTimersToNextFrame();
    vi.useRealTimers();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("opens the same dialog again when it is reopened during its exit", async () => {
    exitSelector = '.ui-dialog-content[data-presence="closed"]';
    const { setOpen } = renderDialog();
    setOpen(true);
    const dialog = await screen.findByRole("dialog");

    setOpen(false);
    await waitFor(() => expect(dialog).toHaveAttribute("data-presence", "closed"));
    setOpen(true);
    await waitFor(() => expect(dialog).toHaveAttribute("data-presence", "open"));

    finishExits();
    flush();
    expect(contents()).toEqual([dialog]);
    expect(dialog).not.toHaveAttribute("inert");
    expect(dialogOpen()).toBe(true);
  });

  it("leaves no dialog behind after ten fast open and close pairs", async () => {
    exitSelector = '.ui-dialog-content[data-presence="closed"]';
    const { setOpen } = renderDialog();
    for (let round = 0; round < 10; round += 1) {
      setOpen(true);
      flush();
      setOpen(false);
      flush();
    }
    expect(contents().length).toBeLessThanOrEqual(1);
    finishExits();
    await waitFor(() => expect(contents()).toHaveLength(0));

    setOpen(true);
    await screen.findByRole("dialog");
    expect(contents()).toHaveLength(1);
  });

  it("unmounts at once when the system asks for reduced motion", async () => {
    exitSelector = ".ui-dialog-content";
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const { setOpen } = renderDialog();
    setOpen(true);
    await screen.findByRole("dialog");

    setOpen(false);
    await waitFor(() => expect(contents()).toHaveLength(0));
    expect(exits).toHaveLength(0);
  });
});

describe("DialogHold", () => {
  it("plays the exit of a dialog that its parent removes to close it, then unmounts it", async () => {
    exitSelector = '.ui-dialog-content[data-presence="closed"]';
    const [offer, setOffer] = createSignal<{ name: string } | null>({ name: "Studio" });
    render(() => (
      <DialogHold when={offer()}>
        {(held) => (
          <Dialog.Root open onOpenChange={(open) => !open && setOffer(null)}>
            <Dialog.Portal>
              <Dialog.Overlay>
                <Dialog.Content aria-label={`Upgrade ${held().name}`}>
                  <Dialog.Title>Upgrade {held().name}</Dialog.Title>
                </Dialog.Content>
              </Dialog.Overlay>
            </Dialog.Portal>
          </Dialog.Root>
        )}
      </DialogHold>
    ));
    const dialog = await screen.findByRole("dialog", { name: "Upgrade Studio" });

    setOffer(null);

    await waitFor(() => expect(dialog).toHaveAttribute("data-presence", "closed"));
    expect(dialog.isConnected).toBe(true);
    expect(dialog).toHaveTextContent("Upgrade Studio");
    await waitFor(() => expect(exits.length).toBeGreaterThan(0));
    finishExits();
    await waitFor(() => expect(contents()).toHaveLength(0));

    setOffer({ name: "Lab" });
    expect(await screen.findByRole("dialog", { name: "Upgrade Lab" })).toHaveAttribute("data-presence", "open");
  });
});

describe("ConfirmDialog exit", () => {
  it("plays its exit on Escape and gives focus back to the button that opened it", async () => {
    exitSelector = '.ui-dialog-content[data-presence="closed"]';
    const [open, setOpen] = createSignal(false);
    const onCancel = vi.fn(() => setOpen(false));
    render(() => (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Delete chat
        </button>
        <ConfirmDialog
          open={open()}
          onCancel={onCancel}
          onConfirm={() => undefined}
          title="Delete this chat?"
          confirmLabel="Delete"
        />
      </>
    ));
    const opener = screen.getByRole("button", { name: "Delete chat" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());

    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(dialog).toHaveAttribute("data-presence", "closed"));
    expect(dialog.isConnected).toBe(true);
    await waitFor(() => expect(opener).toHaveFocus());

    finishExits();
    await waitFor(() => expect(contents()).toHaveLength(0));
    expect(opener).toHaveFocus();
  });
});

describe("ChatVisual full screen exit", () => {
  let shownPopovers: Set<HTMLElement>;

  beforeEach(() => {
    shownPopovers = new Set();
    HTMLElement.prototype.showPopover = function showPopover(this: HTMLElement) {
      shownPopovers.add(this);
      queueMicrotask(() => this.dispatchEvent(new Event("toggle")));
    };
    HTMLElement.prototype.hidePopover = function hidePopover(this: HTMLElement) {
      shownPopovers.delete(this);
      queueMicrotask(() => this.dispatchEvent(new Event("toggle")));
    };
  });

  it("stays full screen until the box exit ends, then returns focus to the expand button", async () => {
    exitSelector = '.chat-visual-box[data-presence="closed"]';
    render(() => <ChatVisual html="<p>Chart</p>" title="Launch chart" onOpenLink={vi.fn()} />);
    const expand = screen.getByRole("button", { name: "Full screen", hidden: true });
    const box = screen.getByTitle("Launch chart").closest<HTMLElement>("[popover]");
    if (!box) throw new Error("The visual has no box.");

    fireEvent.click(expand);
    expect(shownPopovers.has(box)).toBe(true);
    await waitFor(() => expect(box).toHaveAttribute("data-presence", "open"));

    screen.getByTitle("Launch chart").blur();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(box).toHaveAttribute("data-presence", "closed"));
    expect(shownPopovers.has(box)).toBe(true);

    finishExits();
    await waitFor(() => expect(shownPopovers.has(box)).toBe(false));
    await waitFor(() => expect(expand).toHaveFocus());
  });

  it("stays open when the expand is asked again during the exit", async () => {
    exitSelector = '.chat-visual-box[data-presence="closed"]';
    render(() => <ChatVisual html="<p>Chart</p>" title="Launch chart" onOpenLink={vi.fn()} />);
    const expand = screen.getByRole("button", { name: "Full screen", hidden: true });
    const box = screen.getByTitle("Launch chart").closest<HTMLElement>("[popover]");
    if (!box) throw new Error("The visual has no box.");

    fireEvent.click(expand);
    await waitFor(() => expect(box).toHaveAttribute("data-presence", "open"));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(box).toHaveAttribute("data-presence", "closed"));
    fireEvent.click(expand);
    await waitFor(() => expect(box).toHaveAttribute("data-presence", "open"));

    finishExits();
    flush();
    expect(shownPopovers.has(box)).toBe(true);
  });
});
