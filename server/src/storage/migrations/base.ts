/** Columns on every domain table except workspace_settings. */
export const BASE_COLUMNS = `
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL DEFAULT 'default' REFERENCES workspace_settings(id),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL`

export const inList = (values: readonly string[]): string => values.map((v) => `'${v}'`).join(',')
