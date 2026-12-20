import type { MigrationDefinition } from '../migrate.js'

/** Per-step recovery state on the idempotency log. The unique key (conversation, op_key) already exists. */
const migration: MigrationDefinition = {
  up(db) {
    db.exec(`
      ALTER TABLE agent_operations ADD COLUMN step_id TEXT;
      ALTER TABLE agent_operations ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE agent_operations ADD COLUMN error_class TEXT;
      CREATE INDEX idx_agent_ops_confirmation ON agent_operations(confirmation_id, step_id);
    `)
  },
}

export default migration
