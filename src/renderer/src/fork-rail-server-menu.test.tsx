// Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): rail buttons move into the
// server button's menu by their right-click menu, open their page from there, carry their badge to the
// server button, and come back with the row's "Move to rail" or "Reset rail".
import { ServerMenu } from "@openbot/ui/features/servers/ServerMenu";
import { HelpMenu } from "@openbot/ui/features/updates/HelpMenu";
import { PageRail } from "@openbot/ui/features/window/PageRail";
import { EMPTY_RAIL_LAYOUT, type RailLayout } from "@openbot/ui/features/window/rail-layout";
import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import { STORY_SERVERS } from "../stories/fixtures";

function show(initial: RailLayout = EMPTY_RAIL_LAYOUT) {
  const [layout, setLayout] = createSignal<RailLayout>(initial);
  const onSettings = vi.fn();
  const onMarketplace = vi.fn();
  const onGuides = vi.fn();
  const reset = vi.fn(() => setLayout(EMPTY_RAIL_LAYOUT));
  render(() => (
    <PageRail
      hidden={false}
      current="agents"
      pinned={["usage"]}
      onPinChange={() => undefined}
      usageRows={[]}
      onAgents={() => undefined}
      onUsage={() => undefined}
      onMarketplace={onMarketplace}
      onSettings={onSettings}
      settingsNotice="Update ready"
      railLayout={layout()}
      onRailLayoutChange={setLayout}
      onRailReset={reset}
      server={
        <ServerMenu
          rail
          serverName="OpenBot"
          servers={STORY_SERVERS}
          view="menu"
          onViewChange={() => undefined}
          onSelect={() => undefined}
        />
      }
      help={
        <HelpMenu
          news={[]}
          triggerClass="window-rail-button"
          onOpenWhatsNew={() => undefined}
          onOpenChangelog={() => undefined}
          onOpenGuides={onGuides}
          onOpenDiscord={() => undefined}
          onReportProblem={() => undefined}
          onSendFeedback={() => undefined}
        />
      }
    />
  ));
  return { layout, onSettings, onMarketplace, onGuides, reset };
}

const rail = () => {
  const nav = document.querySelector<HTMLElement>("nav.window-rail");
  if (!nav) throw new Error("no rail");
  return nav;
};
const railButton = (name: string | RegExp) => within(rail()).queryByRole("button", { name });
const serverButton = () => {
  const button = rail().querySelector<HTMLElement>(".window-rail-server");
  if (!button) throw new Error("no server button");
  return button;
};

async function chooseFromRailMenu(button: HTMLElement, item: string) {
  fireEvent.contextMenu(button, { clientX: 20, clientY: 20 });
  const menu = await screen.findByRole("menu");
  const choice = within(menu).getByRole("menuitem", { name: item });
  fireEvent.pointerUp(choice, { button: 0, pointerType: "mouse" });
  fireEvent.click(choice);
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

async function openServerMenu() {
  fireEvent.pointerDown(serverButton(), { button: 0, pointerType: "mouse" });
  // The menu is named by its button (aria-labelledby), and hides the rest of the page from queries.
  return waitFor(() => {
    const menu = document.querySelector<HTMLElement>(".server-menu[role='menu']");
    if (!menu) throw new Error("no server menu");
    return menu;
  });
}

it("moves a button into the server menu by its right-click menu, opens its page from there, and moves it back", async () => {
  const { layout, onSettings } = show();
  const settings = railButton(/^Settings/);
  if (!settings) throw new Error("no Settings button");
  // Its badge is on the button while it is on the rail.
  expect(settings.getAttribute("aria-label")).toBe("Settings. Update ready");
  expect(serverButton().getAttribute("aria-label")).not.toContain("Update ready");

  await chooseFromRailMenu(settings, "Move to server menu");
  expect(layout().server).toEqual(["settings"]);
  await waitFor(() => expect(railButton(/^Settings/)).toBeNull());
  // The badge moved with it, onto the server button.
  expect(serverButton().getAttribute("aria-label")).toContain("Settings. Update ready");

  const menu = await openServerMenu();
  const row = within(menu).getByRole("menuitem", { name: "Settings" });
  expect(row.closest("[data-rail-row]")?.getAttribute("data-rail-row")).toBe("settings");
  fireEvent.pointerUp(row, { button: 0, pointerType: "mouse" });
  fireEvent.click(row);
  await waitFor(() => expect(onSettings).toHaveBeenCalledTimes(1));
  expect(onSettings.mock.calls[0]?.[0]).toBe(serverButton());

  const again = await openServerMenu();
  const back = within(again).getByRole("menuitem", { name: "Move Settings to the rail" });
  fireEvent.pointerUp(back, { button: 0, pointerType: "mouse" });
  fireEvent.click(back);
  await waitFor(() => expect(railButton(/^Settings/)).not.toBeNull());
  expect(layout().server).toEqual([]);
});

it("keeps the order the buttons were moved in, and Help keeps its menu as a submenu", async () => {
  const { onGuides } = show();
  const marketplace = railButton("Marketplace");
  const help = railButton("Help");
  if (!marketplace || !help) throw new Error("no Marketplace or Help button");
  await chooseFromRailMenu(marketplace, "Move to server menu");
  await chooseFromRailMenu(help, "Move to server menu");
  await waitFor(() => expect(railButton("Help")).toBeNull());

  const menu = await openServerMenu();
  const rows = [...menu.querySelectorAll<HTMLElement>("[data-rail-row]")].map((row) => row.dataset.railRow);
  expect(rows).toEqual(["marketplace", "help"]);
  const helpRow = within(menu).getByRole("menuitem", { name: "Help" });
  expect(helpRow.getAttribute("aria-haspopup")).toBe("true");
  fireEvent.keyDown(helpRow, { key: "ArrowRight" });
  const submenu = await waitFor(() => {
    const found = screen.getAllByRole("menu").find((element) => within(element).queryByText("Guides"));
    if (!found) throw new Error("no Help submenu");
    return found;
  });
  const guides = within(submenu).getByRole("menuitem", { name: "Guides" });
  fireEvent.pointerUp(guides, { button: 0, pointerType: "mouse" });
  fireEvent.click(guides);
  await waitFor(() => expect(onGuides).toHaveBeenCalledTimes(1));
});

it("starts from a saved layout and resets it", async () => {
  const { reset } = show({ top: [], bottom: [], server: ["marketplace", "settings", "unknown-button"] });
  expect(railButton("Marketplace")).toBeNull();
  expect(railButton(/^Settings/)).toBeNull();
  // An unknown saved id shows nowhere; Help, never moved, is in its normal place.
  expect(railButton("Help")).not.toBeNull();

  const agents = railButton("Agents");
  if (!agents) throw new Error("no Agents button");
  await chooseFromRailMenu(agents, "Reset rail");
  expect(reset).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(railButton("Marketplace")).not.toBeNull());
  expect(railButton(/^Settings/)).not.toBeNull();
});
