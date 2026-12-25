import type { OpenBotMigration } from "./migration";

export const V90_AGENT_THREAD_MODELS_SQL = `
  CREATE TABLE IF NOT EXISTS agent_thread_models (
    thread_id TEXT PRIMARY KEY REFERENCES projection_agent_threads(thread_id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    provider_account_id TEXT,
    reasoning_effort TEXT,
    updated_at TEXT NOT NULL
  );
`;

export const migration: OpenBotMigration = {
  version: 90,
  name: "agent-thread-models",
  up: (db) => db.exec(V90_AGENT_THREAD_MODELS_SQL),
};
