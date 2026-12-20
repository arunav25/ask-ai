import { OPPORTUNITY_STATUSES, TASK_PRIORITIES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

const DATE = "GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'"

export const migration012: MigrationDefinition = {
  version: 12,
  name: 'sales_pipeline',
  up(db) {
    db.exec(`
      ALTER TABLE tasks ADD COLUMN description TEXT;
      ALTER TABLE tasks ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN (${inList(TASK_PRIORITIES)}));
      ALTER TABLE tasks ADD COLUMN completed_at TEXT;
      CREATE INDEX idx_tasks_due ON tasks(workspace_id, due_date);
      CREATE TABLE pipelines (${BASE_COLUMNS},
        name       TEXT NOT NULL,
        archived   INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
        UNIQUE (workspace_id, name)
      );
      CREATE UNIQUE INDEX idx_pipelines_default ON pipelines(workspace_id) WHERE is_default = 1;
      CREATE TABLE pipeline_stages (${BASE_COLUMNS},
        pipeline_id     TEXT NOT NULL REFERENCES pipelines(id),
        name            TEXT NOT NULL,
        position        INTEGER NOT NULL CHECK (position >= 1),
        win_probability INTEGER NOT NULL DEFAULT 0 CHECK (win_probability BETWEEN 0 AND 100),
        archived        INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1)),
        UNIQUE (pipeline_id, position),
        UNIQUE (pipeline_id, name),
        UNIQUE (id, pipeline_id)
      );
      CREATE TABLE opportunities (${BASE_COLUMNS},
        name           TEXT NOT NULL,
        contact_id     TEXT REFERENCES contacts(id),
        company_id     TEXT REFERENCES companies(id),
        lead_id        TEXT REFERENCES leads(id),
        pipeline_id    TEXT NOT NULL REFERENCES pipelines(id),
        stage_id       TEXT NOT NULL,
        owner_id       TEXT REFERENCES users(id),
        value_cents    INTEGER NOT NULL DEFAULT 0 CHECK (value_cents >= 0),
        currency       TEXT NOT NULL DEFAULT 'USD' CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
        expected_close TEXT CHECK (expected_close IS NULL OR expected_close ${DATE}),
        status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN (${inList(OPPORTUNITY_STATUSES)})),
        lost_reason    TEXT,
        closed_at      TEXT,
        FOREIGN KEY (stage_id, pipeline_id) REFERENCES pipeline_stages(id, pipeline_id)
      );
      CREATE INDEX idx_opps_status ON opportunities(workspace_id, status);
      CREATE INDEX idx_opps_stage ON opportunities(stage_id);
      CREATE INDEX idx_opps_contact ON opportunities(contact_id);
      CREATE INDEX idx_opps_company ON opportunities(company_id);
      CREATE INDEX idx_opps_owner ON opportunities(owner_id);
    `)
  },
}

export default migration012
