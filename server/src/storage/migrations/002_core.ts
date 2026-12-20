import { ASSIGNMENT_STRATEGIES, USER_ROLES } from '../../domain/types.js'
import type { MigrationDefinition } from '../migrate.js'
import { BASE_COLUMNS, inList } from './base.js'

export const migration002: MigrationDefinition = {
  version: 2,
  name: 'core',
  up(db) {
    db.exec(`
      CREATE TABLE workspace_settings (
        id                   TEXT PRIMARY KEY,
        timezone             TEXT NOT NULL,
        week_start           TEXT NOT NULL CHECK (week_start = 'monday'),
        reminder_template_id TEXT,
        version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL
      );
      CREATE TABLE users (${BASE_COLUMNS},
        name   TEXT NOT NULL,
        email  TEXT NOT NULL,
        role   TEXT NOT NULL CHECK (role IN (${inList(USER_ROLES)})),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        UNIQUE (workspace_id, email)
      );
      CREATE TABLE teams (${BASE_COLUMNS},
        name              TEXT NOT NULL,
        assignment_strategy TEXT NOT NULL CHECK (assignment_strategy IN (${inList(ASSIGNMENT_STRATEGIES)}))
      );
      CREATE TABLE team_members (${BASE_COLUMNS},
        team_id TEXT NOT NULL REFERENCES teams(id),
        user_id TEXT NOT NULL REFERENCES users(id),
        active  INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        UNIQUE (team_id, user_id)
      );
      CREATE INDEX idx_team_members_user ON team_members(user_id);
      CREATE TABLE companies (${BASE_COLUMNS},
        name     TEXT NOT NULL,
        domain   TEXT,
        owner_id TEXT REFERENCES users(id)
      );
      CREATE TABLE contacts (${BASE_COLUMNS},
        first_name       TEXT NOT NULL,
        last_name        TEXT NOT NULL,
        email            TEXT,
        phone            TEXT,
        company_id       TEXT REFERENCES companies(id),
        owner_id         TEXT REFERENCES users(id),
        marketing_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (marketing_opt_in IN (0,1)),
        archived         INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0,1))
      );
      CREATE INDEX idx_contacts_name ON contacts(workspace_id, last_name, first_name);
      CREATE INDEX idx_contacts_company ON contacts(company_id);
      CREATE INDEX idx_contacts_email ON contacts(email);
    `)
  },
}

export default migration002
