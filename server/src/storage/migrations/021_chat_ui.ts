import type { MigrationDefinition } from '../migrate.js'

export const migration021: MigrationDefinition = {
  version: 21,
  name: 'chat_ui',
  up(db) {
    db.exec(`
      ALTER TABLE conversations ADD COLUMN actor_id TEXT NOT NULL DEFAULT 'user-default';
      ALTER TABLE conversations ADD COLUMN title TEXT NOT NULL DEFAULT '';
      ALTER TABLE messages ADD COLUMN run_json TEXT CHECK (run_json IS NULL OR json_valid(run_json));
      CREATE INDEX idx_conversations_actor_updated ON conversations(actor_id, updated_at DESC, id DESC);
      CREATE TABLE turns (
        actor_id            TEXT NOT NULL,
        turn_id             TEXT NOT NULL,
        conversation_id     TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        user_message_id     TEXT,
        assistant_message_id TEXT,
        message_hash        TEXT NOT NULL,
        status              TEXT NOT NULL CHECK (status IN ('running','done','failed','interrupted')),
        error_code          TEXT,
        retryable           INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL,
        PRIMARY KEY (actor_id, turn_id)
      );
      CREATE INDEX idx_turns_conv ON turns(conversation_id);
    `)
    // Titles of older conversations are derived on read, so an upgraded database equals a fresh seed.
  },
}

export default migration021
