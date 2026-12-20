# Shipped action catalog

Each file here default-exports `defineModule({ id: 'M01', name, description, actions })`.
The registry loads every `*.ts` / `*.js` file in this directory at startup. No core edit is needed.
Test-only modules belong in `server/test/fixtures/`, never here.

## Conventions

- Helper code lives in underscore-prefixed paths such as `_commerce/`. The loader skips them.
- Commerce modules (M25 to M34) use `commerceAction` from `_commerce/kit.ts`. It builds workspace-scoped repos, runs write actions in one transaction and maps storage errors to typed `ActionError` reasons (`not_found`, `version_conflict`, `duplicate`, `invalid_state`).
- Effects: `read` for reads, `write` for creates and updates, `destructive` for archive, void, cancel, reject and deactivate, `external` for simulated sends and payments. External actions only write local records.
