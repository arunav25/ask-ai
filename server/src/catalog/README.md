# Shipped action catalog

Each file here default-exports `defineModule({ id: 'M01', name, description, actions })`.
The registry loads every `*.ts` / `*.js` file in this directory at startup. No core edit is needed.
Test-only modules belong in `server/test/fixtures/`, never here.

## Shared helpers (`_shared/`)

The loader skips names that start with `_`, so `_shared/` is never registered as a module.

- `core.ts`: `repos(ctx)` (workspace-bound repos), `must` (workspace-scoped lookup, `not_found`), `checkVersion`, `assertTransition` (`invalid_state`), `mapStorageErrors`, `fail`, pagination (`pageInput`, `envelope`, `queryPage`) and position helpers (`openSlot`, `renumber`).
- `rules.ts`: pure logic for trigger conditions, workflow validation, form answers and survey branching. No storage access.

## Writing a handler

- Do all reads and writes of one action in `repos(ctx).transaction(...)`. A thrown `ActionError` rolls the whole action back.
- Raise expected outcomes with `fail(reason, message, details)`. Reasons: `not_found`, `invalid_state`, `version_conflict`, `conflict`, `invalid_reference`, `precondition_failed`, `limit_exceeded`, `validation_failed`.
- Unknown ids and ids of another workspace both give `not_found`. A list with no rows is an empty list, not an error.
- Every update takes `expectedVersion` and returns the new `version`. A stale version gives `version_conflict`.

## Effect classes

- `read`: changes no table.
- `write`: inserts or updates local rows that another action can undo.
- `destructive`: deletes rows or discards structure.
- `external`: always combined with `write`. Makes something live or reaches an audience (launch, resume, publish, enable). Simulated: it only writes local rows.

The confirmation layer keys off `destructive` and `external`. Reasoned errors roll the action back, so they mean nothing was committed.

## Conventions

- Helper code lives in underscore-prefixed paths such as `_commerce/`. The loader skips them.
- Commerce modules (M25 to M34) use `commerceAction` from `_commerce/kit.ts`. It builds workspace-scoped repos, runs write actions in one transaction and maps storage errors to typed `ActionError` reasons (`not_found`, `version_conflict`, `duplicate`, `invalid_state`).
- Effects: `read` for reads, `write` for creates and updates, `destructive` for archive, void, cancel, reject and deactivate, `external` for simulated sends and payments. External actions only write local records.
