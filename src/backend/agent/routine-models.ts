import type {
  ListRoutineModelsInput,
  RoutineModelChoice,
  RoutineModelEntry,
  SetRoutineModelInput,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { RoutineInputError } from "@openbot/team-client/routine-schedule";
import { databaseRows } from "../database/database-rows";
import { cachedStatement } from "../database/statement-cache";
import type { OpenBotDatabase } from "../openbot-database";
import { LaneModels, type LaneModelsOptions, laneModelChoice } from "./lane-models";

export class RoutineModels extends LaneModels {
  readonly #database: OpenBotDatabase;

  constructor(options: LaneModelsOptions) {
    super(options, {
      models: "agent_routine_models",
      lanes: "projection_agent_routines",
      key: "routine_id",
      openLanes: "1 = 1",
      gone: () => sourceText("error.backend.routineGone"),
      error: RoutineInputError,
    });
    this.#database = options.database;
  }

  list({ agentId }: ListRoutineModelsInput): RoutineModelEntry[] {
    return databaseRows(
      cachedStatement(
        this.#database.connection,
        `SELECT model.* FROM projection_agent_routines AS routine
         JOIN agent_routine_models AS model ON model.routine_id = routine.routine_id
         WHERE routine.agent_id = ? ORDER BY model.routine_id`,
      ).all(agentId),
    ).flatMap((row) => {
      const model = laneModelChoice(row);
      return model ? [{ routineId: String(row.routine_id), model }] : [];
    });
  }

  set({ agentId, routineId, model }: SetRoutineModelInput): RoutineModelChoice | null {
    return this.choose(agentId, routineId, model);
  }
}
