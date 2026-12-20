import type { MigrationDefinition } from '../migrate.js'

export const migration018: MigrationDefinition = {
  version: 18,
  name: 'confirmations',
  up(db) {
    db.exec(`
      CREATE TABLE confirmations (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id),
        actor_id        TEXT NOT NULL,
        revision        INTEGER NOT NULL,
        operation_hash  TEXT NOT NULL,
        scope_hash      TEXT NOT NULL,
        scope_ids       TEXT NOT NULL CHECK (json_valid(scope_ids)),
        plan            TEXT NOT NULL CHECK (json_valid(plan)),
        preview         TEXT NOT NULL CHECK (json_valid(preview)),
        status          TEXT NOT NULL CHECK (status IN ('pending','approved','declined','superseded','expired','consumed')),
        token_hash      TEXT NOT NULL,
        attempts        INTEGER NOT NULL DEFAULT 0,
        result          TEXT CHECK (result IS NULL OR json_valid(result)),
        created_at      TEXT NOT NULL,
        expires_at      TEXT NOT NULL,
        approved_at     TEXT,
        decided_at      TEXT
      );
      CREATE UNIQUE INDEX uq_confirmations_one_pending ON confirmations(conversation_id) WHERE status = 'pending';
      CREATE INDEX idx_confirmations_conv ON confirmations(conversation_id, created_at);
      ALTER TABLE agent_operations ADD COLUMN plan_revision INTEGER;
      ALTER TABLE agent_operations ADD COLUMN confirmation_id TEXT;
      ALTER TABLE agent_operations ADD COLUMN target_id TEXT;
      CREATE INDEX idx_agent_operations_conf ON agent_operations(confirmation_id) WHERE confirmation_id IS NOT NULL;
    `)
  },
}

export default migration018
