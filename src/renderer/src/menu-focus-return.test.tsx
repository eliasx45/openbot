import { ConfirmDialog, Dialog, DropdownMenu } from "@openbot/ui";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";

// Fork (ux sweep): focus goes back to the opener, not to <body>, when a menu or a dialog that a menu item
// opened closes.
describe("Menu focus return", () => {
  it("gives focus back to the trigger when the content took focus before the menu knew it was open", async () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <DropdownMenu.Root open={open()} onOpenChange={setOpen}>
        <DropdownMenu.Trigger>Server</DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content aria-label="Server menu">
            <DropdownMenu.Item>Local</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    ));
    const trigger = screen.getByRole("button", { name: "Server" });
    // As a mouse click: the trigger never had keyboard focus; the content takes it when it mounts.
    setOpen(true);
    const menu = await screen.findByRole("menu");
    menu.focus();
    await waitFor(() => expect(menu).toHaveFocus());

    fireEvent.keyDown(menu, { key: "Escape" });

    await waitFor(() => expect(open()).toBe(false));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("gives focus back to the menu's trigger when a dialog that a menu item opened closes", async () => {
    const [dialog, setDialog] = createSignal(false);
    render(() => (
      <>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>Actions</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content aria-label="Actions menu">
              <DropdownMenu.Item onSelect={() => setDialog(true)}>Rename</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <Dialog.Root open={dialog()} onOpenChange={setDialog}>
          <Dialog.Portal>
            <Dialog.Content aria-label="Rename">
              <button type="button">Save name</button>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </>
    ));
    const trigger = screen.getByRole("button", { name: "Actions" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Rename" });
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    const shown = await screen.findByRole("dialog", { name: "Rename" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Save name" })).toHaveFocus());

    fireEvent.keyDown(shown, { key: "Escape" });

    await waitFor(() => expect(dialog()).toBe(false));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("gives focus back to the menu's trigger when a confirm dialog that a menu item opened is cancelled", async () => {
    const [confirm, setConfirm] = createSignal(false);
    render(() => (
      <>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>Agent</DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content aria-label="Agent menu">
              <DropdownMenu.Item onSelect={() => setConfirm(true)}>Delete agent</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <ConfirmDialog
          open={confirm()}
          onCancel={() => setConfirm(false)}
          onConfirm={() => undefined}
          title="Delete this agent?"
          confirmLabel="Delete"
        />
      </>
    ));
    const trigger = screen.getByRole("button", { name: "Agent" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Delete agent" });
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    await screen.findByRole("alertdialog");
    await waitFor(() => expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus());

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(confirm()).toBe(false));
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
