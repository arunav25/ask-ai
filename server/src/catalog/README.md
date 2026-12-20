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

## Conventions

- Helper code lives in underscore-prefixed paths such as `_commerce/`. The loader skips them.
- Commerce modules (M25 to M34) use `commerceAction` from `_commerce/kit.ts`. It builds workspace-scoped repos, runs write actions in one transaction and maps storage errors to typed `ActionError` reasons (`not_found`, `version_conflict`, `duplicate`, `invalid_state`).
- Effects: `read` for reads, `write` for creates and updates, `destructive` for archive, void, cancel, reject and deactivate, `external` for simulated sends and payments. External actions only write local records.

## Communications (M11 to M14)

- Helpers live in `_comms/`: `render.ts` (`{{path}}` renderer, unresolved variables are named, never blanked), `sms.ts` (GSM-7 and UCS-2 segments), `delivery.ts` (simulated delivery), `optout.ts`, `conversation.ts` and `messaging.ts` (the draft, send, schedule, cancel and inbound flows shared by M12 and M13).
- Drafting never sends and never writes the conversation timeline. M12.A03 and M13.A03 are the only paths to `sent` here. They write local rows only. `sent` and the schedule actions declare `write` + `external`. Cancel and archive declare `write` + `destructive`.
- A bounce is simulated: SMS numbers ending in `0199` and email addresses starting with `bounce` end as `failed`. `delivered` is never stored. M12.A08 and M13.A08 derive it from the send time and the clock.
- The opt-out flag lives in `contacts.communication_preferences` (also set by M01.A08). `comm_opt_outs` is only an audit trail. Drafts and sends to an opted-out contact give `precondition_failed`.
- Internal comments (`crm_messages.kind = 'internal_comment'`) are never traffic: queries about replies and outreach filter `kind = 'message'`.
- Scheduled messages stay `scheduled` until sent or cancelled. No scheduler dispatches them.
- One open reminder draft per invoice (partial unique index). A second one gives `conflict` and names the first.

## Scheduling conventions (M20 to M24)

- Handlers use `_shared/core.ts` (`repos`, `must`, `fail`, `mapStorageErrors`, `checkVersion`). Helpers live in `_scheduling/`: `time.ts` (zones), `slots.ts` (slot and conflict engine), `guards.ts` (transitions, URL and intake checks, `bookAppointment`).
- Time zones: a calendar owns an IANA zone. Slot math and weekly hours use it. Search filters (`from`/`to` local dates, half open) use the workspace zone. Stored instants are ISO UTC.
- DST: wall times convert with `zonedToUtc`, never with 24 hour offsets. A nonexistent local time (spring forward gap) is rejected with `validation_failed` on `start`/`end`. An ambiguous one (fall back) takes the first occurrence. Weekly hours that fall in a gap land after it.
- Slots: `(weekly windows + open overrides) - blocks - booked appointments padded by the buffers`, minus slots before now plus notice or after now plus horizon. Only `booked` appointments block. Cancelled and completed ones never do. Booked rows are scoped to the host.
- Existing `availability` rows (rep time off, used by assignment) are not touched. Date-specific hours and blocks live in `calendar_time_rules`.
- Versioned rows take `expectedVersion`. A stale one gives `version_conflict`. Child edits (attendees, hours) bump the parent version.
- Effects: `destructive` for cancel, archive, remove and unpublish. Publish is `write` + `external`, unpublish is `write` + `external` + `destructive`. Nothing is sent: publishing writes a status and a timestamp.
- M20.A10 refuses to archive a calendar that has future booked appointments or a published booking page (`precondition_failed`).
- Waitlist positions are dense and 1-based. Cancelling or promoting a waitlisted row renumbers the rest. Raising capacity never promotes anyone.
