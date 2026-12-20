import type { MigrationDefinition } from '../migrate.js'

export const migration001: MigrationDefinition = {
  version: 1,
  name: 'init',
  up(db) {
    db.exec(`
      CREATE TABLE conversations (
        id           TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL DEFAULT 'default',
        context_json TEXT NOT NULL DEFAULT '{}',
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );
      CREATE TABLE messages (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        seq             INTEGER NOT NULL,
        role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content         TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        UNIQUE (conversation_id, seq)
      );
      CREATE INDEX idx_messages_conv_seq ON messages(conversation_id, seq);
    `)
  },
}

export default migration001
