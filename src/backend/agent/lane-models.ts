import {
  type AgentBackupModelChoice,
  type AgentModelChoice,
  type AgentProviderId,
  type AgentReasoningEffort,
  type AgentSummary,
  copyRoutineModel,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isAgentBackupModelChoice,
  sameAgentModelChoice,
} from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { databaseRow, databaseRows } from "../database/database-rows";
import { cachedStatement } from "../database/statement-cache";
import type { OpenBotDatabase } from "../openbot-database";

export interface LaneModelHooks {
  agent(agentId: string): AgentSummary | undefined;
  allowed(agent: AgentSummary, choice: AgentModelChoice): boolean;
  offered(choice: AgentModelChoice): boolean;
  held(agent: AgentSummary, choice: AgentModelChoice): boolean;
  mayTryRefused(agent: AgentSummary, choice: AgentModelChoice, chosenAt: number): boolean;
  ready(agent: AgentSummary, choice: AgentModelChoice): boolean;
  account(agent: AgentSummary, choice: AgentModelChoice): AgentModelChoice;
  effort(choice: AgentModelChoice, wanted: AgentReasoningEffort): AgentReasoningEffort;
  changed(agentId: string): void;
}

export interface LaneModelsOptions {
  database: OpenBotDatabase;
  hooks: LaneModelHooks;
}

export interface LaneModelTables {
  models: "agent_routine_models" | "agent_thread_models";
  lanes: "projection_agent_routines" | "projection_agent_threads";
  key: "routine_id" | "thread_id";
  openLanes: string;
  gone(): string;
  error: new (message: string) => Error;
}

export class LaneModels {
  readonly #database: OpenBotDatabase;
  readonly #hooks: LaneModelHooks;
  readonly #tables: LaneModelTables;
  readonly #chosenAt = new Map<string, number>();
  readonly #lastRuns = new Map<string, { model: AgentBackupModelChoice; own: boolean }>();

  constructor(options: LaneModelsOptions, tables: LaneModelTables) {
    this.#database = options.database;
    this.#hooks = options.hooks;
    this.#tables = tables;
  }

  chosenByPerson(key: string): void {
    this.#chosenAt.set(key, Date.now());
  }

  choose(
    agentId: string,
    key: string,
    requested: AgentBackupModelChoice | null,
    now = new Date().toISOString(),
  ): AgentBackupModelChoice | null {
    const agent = this.#hooks.agent(agentId);
    if (!agent || !this.#owns(agentId, key)) throw new this.#tables.error(this.#tables.gone());
    this.write(key, requested && this.checked(agent, requested, this.choice(key)), now);
    this.#hooks.changed(agentId);
    return this.choice(key);
  }

  checked(
    agent: AgentSummary,
    requested: AgentBackupModelChoice,
    saved: AgentBackupModelChoice | null = null,
  ): AgentBackupModelChoice {
    const model = withAccount(requested, agent);
    if (isSame(saved, model)) return model;
    if (!this.#hooks.allowed(agent, model))
      throw new this.#tables.error(sourceText("error.agent.workspaceOnlyMacOnly"));
    if (!this.#hooks.offered(withoutDefaultAccount(model)))
      throw new this.#tables.error(sourceText("error.agent.modelUnavailable"));
    return model;
  }

  write(key: string, model: AgentBackupModelChoice | null, now: string): void {
    const db = this.#database.connection;
    const { models, key: column } = this.#tables;
    if (!model) {
      cachedStatement(db, `DELETE FROM ${models} WHERE ${column} = ?`).run(key);
      return;
    }
    cachedStatement(
      db,
      `INSERT INTO ${models}
         (${column}, provider, model, provider_account_id, reasoning_effort, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(${column}) DO UPDATE SET provider = excluded.provider, model = excluded.model,
         provider_account_id = excluded.provider_account_id, reasoning_effort = excluded.reasoning_effort,
         updated_at = excluded.updated_at`,
    ).run(key, model.provider, model.model, model.providerAccountId ?? null, model.reasoningEffort ?? null, now);
  }

  choice(key: string): AgentBackupModelChoice | null {
    const row = databaseRow(
      cachedStatement(
        this.#database.connection,
        `SELECT * FROM ${this.#tables.models} WHERE ${this.#tables.key} = ?`,
      ).get(key),
    );
    return row ? laneModelChoice(row) : null;
  }

  agentIdsOn(provider: AgentProviderId): Set<string> {
    const { models, lanes, key, openLanes } = this.#tables;
    return new Set(
      databaseRows(
        cachedStatement(
          this.#database.connection,
          `SELECT DISTINCT lane.agent_id FROM ${models} AS model
           JOIN ${lanes} AS lane ON lane.${key} = model.${key}
           WHERE model.provider = ? AND ${openLanes}`,
        ).all(provider),
      ).map((row) => String(row.agent_id)),
    );
  }

  duplicate(copies: ReadonlyMap<string, { id: string }>, now = new Date().toISOString()): void {
    for (const [sourceId, copy] of copies) {
      const model = this.choice(sourceId);
      if (model) this.write(copy.id, model, now);
    }
  }

  leaveAccount(provider: AgentProviderId, accountId: string): void {
    const db = this.#database.connection;
    const { models, lanes, key } = this.#tables;
    const agentIds = databaseRows(
      cachedStatement(
        db,
        `SELECT DISTINCT lane.agent_id FROM ${models} AS model
         JOIN ${lanes} AS lane ON lane.${key} = model.${key}
         WHERE model.provider = ? AND model.provider_account_id = ?`,
      ).all(provider, accountId),
    ).map((row) => String(row.agent_id));
    cachedStatement(
      db,
      `UPDATE ${models} SET provider_account_id = ? WHERE provider = ? AND provider_account_id = ?`,
    ).run(DEFAULT_PROVIDER_ACCOUNT_ID, provider, accountId);
    for (const agentId of agentIds) this.#hooks.changed(agentId);
  }

  lastRanOwnModel(key: string): boolean {
    return this.#lastRuns.get(key)?.own === true;
  }

  runsOwnModel(agent: AgentSummary, key: string): boolean {
    return this.#ownChoice(agent, key) !== null;
  }

  runAgent(agent: AgentSummary, key: string | null): AgentSummary {
    return this.runAgentOn(agent, key === null ? null : this.choice(key), key);
  }

  runAgentOn(agent: AgentSummary, choice: AgentBackupModelChoice | null, key: string | null): AgentSummary {
    const own = this.#allowedChoice(agent, choice);
    if (!own) return agent;
    const target = this.#hooks.account(agent, own);
    const chosenAt = key === null ? undefined : this.#chosenAt.get(key);
    const triesRefused = chosenAt !== undefined && this.#hooks.mayTryRefused(agent, target, chosenAt);
    const chosen =
      agent.backupModels?.automatic && !triesRefused && this.#hooks.held(agent, target)
        ? (this.#backup(agent, target) ?? { ...own, ...target })
        : { ...own, ...target };
    return onModel(agent, chosen, this.#hooks.effort(chosen, chosen.reasoningEffort ?? agent.reasoningEffort));
  }

  runStarted(agent: AgentSummary, key: string, run: AgentSummary): void {
    this.#lastRuns.set(key, { model: copyRoutineModel(run), own: run !== agent });
  }

  lastRunAgent(agent: AgentSummary, key: string, threadId: string | null): AgentSummary {
    const last = this.#lastRuns.get(key)?.model ?? (threadId ? this.#sessionModel(agent, key, threadId) : null);
    return last ? onModel(agent, last, last.reasoningEffort ?? agent.reasoningEffort) : this.runAgent(agent, key);
  }

  turnFailsOver(agent: AgentSummary, key: string): boolean | null {
    const last = this.#lastRuns.get(key);
    return last?.own ? this.failsOver(agent, key, last.model) : null;
  }

  #sessionModel(agent: AgentSummary, key: string, threadId: string): AgentBackupModelChoice | null {
    const session = this.#database.listProviderSessions(threadId).findLast((candidate) => candidate.state === "active");
    if (!session || session.provider === this.runAgent(agent, key).provider) return null;
    const { provider, model } = session;
    const known = [this.choice(key), ...(agent.backupModels?.order ?? [])].find(
      (choice) => choice?.provider === provider && choice.model === model,
    );
    return known ? withoutDefaultAccount(known) : { provider, model };
  }

  failsOver(agent: AgentSummary, key: string, failed: AgentModelChoice): boolean {
    return (
      this.#ownChoice(agent, key) !== null &&
      agent.backupModels?.automatic === true &&
      this.#backup(agent, failed) !== undefined
    );
  }

  #ownChoice(agent: AgentSummary, key: string): AgentBackupModelChoice | null {
    return this.#allowedChoice(agent, this.choice(key));
  }

  #allowedChoice(agent: AgentSummary, own: AgentBackupModelChoice | null): AgentBackupModelChoice | null {
    return own && this.#hooks.allowed(agent, own) ? withoutDefaultAccount(own) : null;
  }

  #backup(agent: AgentSummary, left: AgentModelChoice): AgentBackupModelChoice | undefined {
    return agent.backupModels?.order.find(
      (choice) =>
        !sameAgentModelChoice(choice, left) && this.#hooks.allowed(agent, choice) && this.#hooks.ready(agent, choice),
    );
  }

  #owns(agentId: string, key: string): boolean {
    return (
      cachedStatement(
        this.#database.connection,
        `SELECT 1 FROM ${this.#tables.lanes} WHERE ${this.#tables.key} = ? AND agent_id = ?`,
      ).get(key, agentId) !== undefined
    );
  }
}

function onModel(agent: AgentSummary, choice: AgentModelChoice, reasoningEffort: AgentReasoningEffort): AgentSummary {
  if (sameAgentModelChoice(agent, choice)) return { ...agent, reasoningEffort };
  const {
    providerAccountId: _account,
    pinnedAccountId: _pinned,
    fastMode: _fast,
    ultrafast: _ultrafast,
    usageLimitReturn: _return,
    pendingRuntime: _pending,
    ...rest
  } = agent;
  return {
    ...rest,
    provider: choice.provider,
    model: choice.model,
    reasoningEffort,
    ...(choice.providerAccountId === undefined ? {} : { providerAccountId: choice.providerAccountId }),
  };
}

function withAccount(choice: AgentBackupModelChoice, agent: AgentSummary): AgentBackupModelChoice {
  const followed = choice.provider === agent.provider ? agent.providerAccountId : undefined;
  return { ...choice, providerAccountId: choice.providerAccountId ?? followed ?? DEFAULT_PROVIDER_ACCOUNT_ID };
}

function withoutDefaultAccount({ providerAccountId, ...choice }: AgentBackupModelChoice): AgentBackupModelChoice {
  return providerAccountId === undefined || providerAccountId === DEFAULT_PROVIDER_ACCOUNT_ID
    ? choice
    : { ...choice, providerAccountId };
}

function isSame(saved: AgentBackupModelChoice | null, next: AgentBackupModelChoice): boolean {
  return saved !== null && sameAgentModelChoice(saved, next);
}

export function laneModelChoice(row: DynamicRecord): AgentBackupModelChoice | null {
  const choice = {
    provider: row.provider,
    model: row.model,
    ...(row.provider_account_id === null ? {} : { providerAccountId: row.provider_account_id }),
    ...(row.reasoning_effort === null ? {} : { reasoningEffort: row.reasoning_effort }),
  };
  return isAgentBackupModelChoice(choice) ? copyRoutineModel(choice) : null;
}
