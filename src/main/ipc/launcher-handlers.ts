// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher's IPC. Settings and "open" come
// from the main window; everything else only from the launcher window itself. This computer only.

import {
  isLauncherHotkey,
  isLauncherOpenItem,
  LAUNCHER_TABS,
  type LauncherConfigureInput,
  type LauncherHotkey,
  type LauncherOpenItem,
} from "@openbot/contracts/planner-launcher";
import type { IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import { LAUNCHER_QUESTION_LIMIT, type PlannerLauncher } from "../../backend/planner/planner-launcher";
import type { LauncherWindowController } from "../launcher-window";
import { authorizedHandler, eventHandler, type IpcGroupHandlers } from "./define-ipc-group";

const hotkey = z.custom<LauncherHotkey>(isLauncherHotkey, "Not a hotkey.");
const openInput = z.strictObject({ tab: z.enum(LAUNCHER_TABS).optional(), query: z.string().max(500).optional() });
const configure = z.strictObject({
  enabled: z.boolean().optional(),
  hotkey: hotkey.optional(),
  plannerPreview: z.boolean().optional(),
  allowConflict: z.boolean().optional(),
});
const question = z.strictObject({ question: z.string().max(LAUNCHER_QUESTION_LIMIT) });
const ask = z.strictObject({
  question: z.string().min(1).max(LAUNCHER_QUESTION_LIMIT),
  agentId: z.string().min(1).max(128).optional(),
});
const height = z.number().finite().min(0).max(4_000);

function decoder<T>(schema: z.ZodType<T>, label: string) {
  return (value: unknown): T => {
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new Error(`Invalid launcher ${label} request.`);
    return parsed.data;
  };
}

function decodeItem(value: unknown): LauncherOpenItem {
  if (!isLauncherOpenItem(value)) throw new Error("Invalid launcher item.");
  return value;
}

export function launcherIpcHandlers(dependencies: {
  launcher: LauncherWindowController | null;
  planner: () => PlannerLauncher | null;
}): Pick<IpcGroupHandlers, "launcher"> {
  const launcher = () => {
    if (!dependencies.launcher) throw new Error("The launcher is not on this computer.");
    return dependencies.launcher;
  };
  const backend = () => {
    const current = dependencies.planner();
    if (!current) throw new Error("The planner is not ready.");
    return current;
  };
  const fromMain = (event: IpcMainInvokeEvent) => {
    if (!launcher().mainRendererIds.has(event.sender.id)) throw new Error("Rejected launcher request.");
  };
  const fromLauncher = (event: IpcMainInvokeEvent) => {
    if (!launcher().launcherRendererIds.has(event.sender.id)) throw new Error("Rejected launcher request.");
  };
  return {
    launcher: {
      open: authorizedHandler(fromMain, decoder(openInput, "open"), (_event, input) =>
        launcher().open(
          {
            ...(input.tab === undefined ? {} : { tab: input.tab }),
            ...(input.query === undefined ? {} : { query: input.query }),
          },
          "app",
        ),
      ),
      status: eventHandler((event) => {
        fromMain(event);
        return launcher().status();
      }),
      configure: authorizedHandler(fromMain, decoder(configure, "settings"), (_event, input) =>
        launcher().configure({
          ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
          ...(input.hotkey === undefined ? {} : { hotkey: input.hotkey }),
          ...(input.plannerPreview === undefined ? {} : { plannerPreview: input.plannerPreview }),
          ...(input.allowConflict === undefined ? {} : { allowConflict: input.allowConflict }),
        } satisfies LauncherConfigureInput),
      ),
      checkHotkey: authorizedHandler(fromMain, decoder(hotkey, "hotkey"), (_event, value) =>
        launcher().checkHotkey(value),
      ),
      dismissed: eventHandler((event) => {
        fromLauncher(event);
        launcher().dismissed();
      }),
      requestFocus: eventHandler((event) => {
        fromLauncher(event);
        launcher().requestFocus();
      }),
      setHeight: authorizedHandler(fromLauncher, decoder(height, "height"), (_event, value) =>
        launcher().setHeight(value),
      ),
      openItem: authorizedHandler(fromLauncher, decodeItem, (_event, item) => launcher().openItem(item)),
      pickBot: authorizedHandler(fromLauncher, decoder(question, "bot"), (_event, input) =>
        backend().pick(input.question),
      ),
      ask: authorizedHandler(fromLauncher, decoder(ask, "ask"), (_event, input) =>
        backend().ask({
          question: input.question,
          ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
        }),
      ),
      recentNotes: eventHandler((event) => {
        fromLauncher(event);
        return backend().recentNotes();
      }),
    },
  };
}
