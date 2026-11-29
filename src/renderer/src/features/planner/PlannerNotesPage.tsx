// Fork (docs/fork/FEATURES.md #155, WP-NOTES): the Notes page in the window (replaces the stub).
import { NotesPage } from "@openbot/ui/features/notes/NotesPage";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { desktopNotesHost } from "./notes-port";

export function PlannerNotesPage() {
  const { t } = useText();
  const { agentList } = useAgents();
  const navigation = useNavigation();
  const host = desktopNotesHost({ agents: agentList, selectAgent: (id) => navigation.selectAgent(id) });
  return (
    <div class="planner-stub-page planner-notes-page">
      <PageHeader title={t("app.rail.notes")} />
      <NotesPage host={host} title="" />
    </div>
  );
}
