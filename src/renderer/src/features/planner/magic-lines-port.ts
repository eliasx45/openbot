// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): Magic Lines on the desktop: the `magicLines` IPC
// (this computer only, the actor is the user) and the bots the user can pick.
import type { MagicLinesHost } from "@openbot/ui/features/notes/magic-lines/magic-host";

interface Agent {
  id: string;
  name: string;
}

export function desktopMagicLinesHost(options: { agents: () => readonly Agent[] }): MagicLinesHost {
  const api = () => window.openbot.magicLines;
  return {
    ask: (input) => api().ask(input),
    cached: (input) => api().cached(input),
    store: (input) => api().store(input),
    bot: (noteId) => api().bot({ noteId }),
    bots: () => options.agents().map((agent) => ({ id: agent.id, name: agent.name })),
    presets: () => api().presets(),
    savePreset: (id, prompt) => api().savePreset({ id, prompt }),
    decidePreset: (id, apply) => api().decidePreset({ id, apply }),
    settings: () => api().settings(),
    rates: () => api().rates(),
    online: () => navigator.onLine,
  };
}
