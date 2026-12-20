import type { MigrationDefinition } from '../migrate.js'

export const migration006: MigrationDefinition = {
  version: 6,
  name: 'llm_ledger',
  up(db) {
    db.exec(`
      CREATE TABLE llm_attempts (
        request_id         TEXT NOT NULL,
        attempt            INTEGER NOT NULL,
        kind               TEXT NOT NULL CHECK (kind IN ('first','retry','repair')),
        provider           TEXT NOT NULL,
        model              TEXT NOT NULL,
        purpose            TEXT,
        input_tokens       INTEGER NOT NULL,
        output_tokens      INTEGER NOT NULL,
        cache_read_tokens  INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        cost_micros        INTEGER NOT NULL,
        latency_ms         INTEGER NOT NULL,
        outcome            TEXT NOT NULL CHECK (outcome IN ('ok','error')),
        error_code         TEXT,
        http_status        INTEGER,
        cap_hit            TEXT,
        pricing_json       TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        PRIMARY KEY (request_id, attempt)
      );
      CREATE TABLE llm_requests (
        request_id         TEXT PRIMARY KEY,
        provider           TEXT NOT NULL,
        model              TEXT NOT NULL,
        calls              INTEGER NOT NULL,
        retries            INTEGER NOT NULL,
        repairs            INTEGER NOT NULL,
        input_tokens       INTEGER NOT NULL,
        output_tokens      INTEGER NOT NULL,
        cache_read_tokens  INTEGER NOT NULL,
        cache_write_tokens INTEGER NOT NULL,
        cost_micros        INTEGER NOT NULL,
        latency_ms         INTEGER NOT NULL,
        success            INTEGER NOT NULL,
        error_code         TEXT,
        cap_hit            TEXT,
        created_at         TEXT NOT NULL
      );
      CREATE INDEX idx_llm_requests_created ON llm_requests(created_at);
    `)
  },
}

export default migration006
