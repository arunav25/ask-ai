import type { MigrationDefinition } from '../migrate.js'

export const migration017: MigrationDefinition = {
  version: 17,
  name: 'agent',
  up(db) {
    db.exec(`
      CREATE TABLE conversation_context (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id),
        revision        INTEGER NOT NULL DEFAULT 0,
        data            TEXT NOT NULL CHECK (json_valid(data)),
        updated_at      TEXT NOT NULL
      );
      CREATE TABLE agent_operations (
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        op_key          TEXT NOT NULL,
        action_id       TEXT NOT NULL,
        status          TEXT NOT NULL CHECK (status IN ('started','done')),
        result          TEXT CHECK (result IS NULL OR json_valid(result)),
        created_at      TEXT NOT NULL,
        updated_at      TEXT NOT NULL,
        PRIMARY KEY (conversation_id, op_key)
      );
      CREATE TABLE agent_traces (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        user_message_id TEXT NOT NULL,
        status          TEXT NOT NULL,
        trace           TEXT NOT NULL CHECK (json_valid(trace)),
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_agent_traces_conv ON agent_traces(conversation_id, created_at);
    `)
  },
}

export default migration017
