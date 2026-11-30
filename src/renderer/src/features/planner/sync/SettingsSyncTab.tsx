// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync. Loads the sync status, shows a change at
// once (the cycle it starts runs behind), and asks macOS for access only on the user's own click: turning on
// Apple Calendar or Reminders for the first time, or "Allow access".

import type { OpenBotDesktopApi } from "@openbot/contracts/ipc";
import type {
  PlannerSyncConfigInput,
  PlannerSyncSourceStatus,
  PlannerSyncStatus,
} from "@openbot/contracts/planner-sync";
import type { JSX } from "@solidjs/web";
import { createSignal, onSettled } from "solid-js";
import { onScopedAgentEvent, type ScopedAgentEventSource } from "../../../agent-event-hub";
import { PlannerSyncSettings } from "./PlannerSyncSettings";

export interface PlannerSyncPort {
  plannerSync: OpenBotDesktopApi["plannerSync"];
  agent: ScopedAgentEventSource;
}

function plannerSyncPort(): PlannerSyncPort {
  return window.openbot;
}

/** The change as the list will show it, before the main process answers. */
function optimisticSource(source: PlannerSyncSourceStatus, input: PlannerSyncConfigInput): PlannerSyncSourceStatus {
  return {
    ...source,
    ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    ...(input.direction !== undefined ? { direction: input.direction } : {}),
    ...(input.folders !== undefined ? { folders: input.folders } : {}),
    ...(input.dueTasks !== undefined ? { dueTasks: input.dueTasks } : {}),
    ...(input.targetCalendarId !== undefined
      ? input.targetCalendarId === null
        ? { targetCalendarId: undefined }
        : { targetCalendarId: input.targetCalendarId }
      : {}),
    calendars: source.calendars.map((calendar) => {
      const shown = input.calendars?.[calendar.id];
      const color = input.colors?.[calendar.id];
      return {
        ...calendar,
        ...(shown !== undefined ? { enabled: shown } : {}),
        ...(color !== undefined ? { color: color ?? calendar.sourceColor } : {}),
      };
    }),
  };
}

export function SettingsSyncTab(props: { selectMount?: HTMLElement | undefined; port?: PlannerSyncPort }): JSX.Element {
  const port = () => props.port ?? plannerSyncPort();
  const [status, setStatus] = createSignal<PlannerSyncStatus | null>(null);
  const [connecting, setConnecting] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  let reload: ReturnType<typeof setTimeout> | undefined;
  let active = true;

  const load = () =>
    port()
      .plannerSync.status()
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => undefined);
  const soon = () => {
    if (reload) clearTimeout(reload);
    reload = setTimeout(() => void load(), 400);
  };

  onSettled(() => {
    void load();
    const events = onScopedAgentEvent(port().agent, (scoped) => {
      if (scoped.event.type === "planner-changed") soon();
    });
    const tick = setInterval(() => {
      setNow(Date.now());
      if (connecting() || status()?.sources.some((source) => source.syncing)) void load();
    }, 2_000);
    return () => {
      active = false;
      events();
      clearInterval(tick);
      if (reload) clearTimeout(reload);
    };
  });

  const patch = (input: PlannerSyncConfigInput) =>
    setStatus((current) =>
      current
        ? {
            ...current,
            sources: current.sources.map((source) =>
              source.source === input.source ? optimisticSource(source, input) : source,
            ),
          }
        : current,
    );

  async function configure(input: PlannerSyncConfigInput): Promise<void> {
    const source = status()?.sources.find((entry) => entry.source === input.source);
    if (input.enabled && source && source.kind !== "google" && source.permission === "notDetermined") {
      // The user's click: macOS shows its prompt once.
      const granted = await port().plannerSync.requestAccess({ kind: source.kind });
      if (granted !== "fullAccess") {
        void load();
        return;
      }
    }
    patch(input);
    try {
      setStatus(await port().plannerSync.configure(input));
    } catch {
      void load();
    }
  }

  return (
    <PlannerSyncSettings
      status={status()}
      googleConnecting={connecting()}
      now={now}
      selectMount={props.selectMount}
      onConfigure={(input) => void configure(input)}
      onSyncNow={(source) => {
        setStatus((current) =>
          current
            ? {
                ...current,
                sources: current.sources.map((entry) =>
                  entry.enabled && (source === undefined || entry.source === source)
                    ? { ...entry, syncing: true }
                    : entry,
                ),
              }
            : current,
        );
        void port()
          .plannerSync.syncNow(source === undefined ? {} : { source })
          .finally(() => void load());
      }}
      onRequestAccess={(kind) =>
        void port()
          .plannerSync.requestAccess({ kind })
          .finally(() => void load())
      }
      onConnectGoogle={() => {
        setConnecting(true);
        void port()
          .plannerSync.connectGoogle()
          .then((result) => {
            if (!result.url) setConnecting(false);
            setTimeout(() => setConnecting(false), 120_000);
          })
          .catch(() => setConnecting(false));
      }}
      onRemoveSource={(source) =>
        void port()
          .plannerSync.removeSource({ source })
          .then(setStatus)
          .catch(() => void load())
      }
    />
  );
}
