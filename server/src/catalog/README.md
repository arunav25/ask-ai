# Shipped action catalog

Each file here default-exports `defineModule({ id: 'M01', name, description, actions })`.
The registry loads every `*.ts` / `*.js` file in this directory at startup. No core edit is needed.
Test-only modules belong in `server/test/fixtures/`, never here.

## Authoring a module

Shared helpers live in `_shared/`. The loader skips files that start with `_`.

| Helper | Use |
| --- | --- |
| `scope.ts` `withScope(ctx)` | Workspace-scoped repos, `newId(prefix)` (deterministic from the request id), `now()`, `tx()`. The only place that binds storage to `ctx.workspace.id`. |
| `errors.ts` `read` / `write` | Wrap a handler body. `write` runs one transaction. Storage errors map to typed `ActionError` reasons. |
| `errors.ts` `fail`, `mustFind`, `updateRow` | Typed failures (`not_found`, `version_conflict`, `duplicate`, `invalid_reference`, `invalid_state`, `invalid_input`), lookups, and compare-and-set updates with optional `expectedVersion`. |
| `schemas.ts`, `page.ts` | Common zod pieces, pagination (limit up to 100) and `LIKE` escaping. |
| `entities.ts` | The one list of record types that notes, tags, custom fields and activity can point at. Add a type here and in migration `CHECK` lists. |
| `activity.ts` | `logActivity` writes the contact timeline. Summaries are fixed templates, never free text. |
| `filter.ts` | Smart list filter DSL, compiled to parameterised SQL over a field whitelist. |

Rules:

- Raw SQL must filter `workspace_id = s.ws`.
- The dispatcher drops `ActionError.details`. Put ids in the message as `(id: x)`; `parseReasonId` reads them back.
- Effects: `read` for get, search and list. `write` for create and update. `destructive` for merge, delete, remove, archive, cancel and convert. Modules M01 to M10 declare no `external` effect because they send nothing.
- Each action needs a `Mxx.Ayy smoke` and a `Mxx.Ayy invalid` test in `server/test/catalog/`. `catalog-all.spec.ts` checks this.
