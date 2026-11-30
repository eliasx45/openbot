// Fork (docs/fork/FEATURES.md #155, WP-NOTES): the Notes page in the window (replaces the stub).
import { NotesPage } from "@openbot/ui/features/notes/NotesPage";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { useText } from "@openbot/ui/text";
import { useNavigation } from "../../navigation";
import { useAgents } from "../agents/agents-context";
import { useWindowPage } from "../window/window-page-context";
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
  return (
    <div class="planner-stub-page planner-notes-page">
      <PageHeader title={t("app.rail.notes")} />
      <NotesPage host={host} title="" />
    </div>
  );
}
