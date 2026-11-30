// Fork (docs/fork/FEATURES.md #155, WP-NOTES): the Notes page in the window (replaces the stub).
import { magicLinesExtension } from "@openbot/ui/features/notes/magic-lines/MagicLines";
import { NotesPage } from "@openbot/ui/features/notes/NotesPage";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { createMemo, Show } from "solid-js";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { plannerOpenRequest } from "../undo/undo-open";
import { useWindowPage } from "../window/window-page-context";
import { desktopMagicLinesHost } from "./magic-lines-port";
import { desktopNotesHost } from "./notes-port";
import { setPlannerOpenViewId } from "./planner-views-port";
import { plannerOpenEntry } from "./views-page";

export function PlannerNotesPage() {
  const { t } = useText();
  const { agentList } = useAgents();
  const navigation = useNavigation();
  const windowPage = useWindowPage();
  const host = desktopNotesHost({
    agents: agentList,
    selectAgent: (id) => navigation.selectAgent(id),
    // Fork (WP-VIEWS): a view block's ↗ opens the view's page; its events open the Calendar.
    openView: (id) => {
      setPlannerOpenViewId(id);
      windowPage.openPlannerPage("views", null);
    },
    openItem: (entry) => plannerOpenEntry(entry, (page) => windowPage.openPlannerPage(page, null)),
  });
  // Fork (WP-MAGIC): Magic Lines ✦ in every open note and task note.
  const magic = magicLinesExtension({ host: desktopMagicLinesHost({ agents: agentList }), notes: host });
  const noteRequest = createMemo(
    () => {
      const request = plannerOpenRequest();
      return { id: request?.ref.entity === "note" ? request.ref.id : undefined, seq: request?.seq ?? 0 };
    },
    { equals: (left, right) => left.id === right.id && (left.id === undefined || left.seq === right.seq) },
  );
  return (
    <div class="planner-stub-page planner-notes-page">
      <PageHeader title={t("app.rail.notes")} />
      {/* Fork ("⌥Space launcher", WP-UNDO): a note opened from elsewhere opens here, also on a page already shown. */}
      <Show keyed when={noteRequest()}>
        {(request) => <NotesPage host={host} title="" extension={magic} initialNoteId={request.id} />}
      </Show>
    </div>
  );
}
