/** Typed storage errors. Handlers map them to user-facing errors later. */
export class StorageError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = new.target.name
  }
}

export class NotFoundError extends StorageError {
  constructor(
    readonly table: string,
    readonly id: string,
  ) {
    super('not_found', `${table} ${id} not found`)
  }
}

export class VersionConflictError extends StorageError {
  constructor(
    readonly table: string,
    readonly id: string,
    readonly expected: number,
    readonly actual: number | null,
  ) {
    super('version_conflict', `${table} ${id} changed: expected version ${expected}, found ${actual ?? 'none'}`)
  }
}

export class ForeignKeyError extends StorageError {
  constructor(table: string) {
    super('foreign_key', `${table}: foreign key violation`)
  }
}

export class UniqueConstraintError extends StorageError {
  constructor(
    table: string,
    readonly columns: string[],
  ) {
    super('unique', `${table}: duplicate value for ${columns.join(', ')}`)
  }
}

export class CheckConstraintError extends StorageError {
  constructor(table: string, detail: string) {
    super('check', `${table}: ${detail}`)
  }
}
