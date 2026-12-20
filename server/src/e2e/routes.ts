import type { FastifyInstance } from 'fastify'
import type { Clock } from '../runtime.js'
import type { Db, SqlValue } from '../storage/db.js'
import { dumpLogicalState, stateHash } from '../storage/stateHash.js'

/** Read-only state for browser tests. Fixed queries, no raw SQL, no secrets. */
const ENTITIES = {
  tasks: { table: 'tasks', columns: 'id, title, lead_id, contact_id, owner_id, due_date, status, idempotency_key', filters: ['id', 'lead_id', 'contact_id', 'owner_id', 'status', 'due_date'] },
  contacts: { table: 'contacts', columns: 'id, first_name, last_name, email, owner_id', filters: ['id', 'email', 'owner_id'] },
  leads: { table: 'leads', columns: 'id, contact_id, campaign_id, status, owner_id', filters: ['id', 'contact_id', 'owner_id', 'status'] },
  emails: { table: 'emails', columns: 'id, contact_id, invoice_id, kind, status, subject, sent_at', filters: ['id', 'contact_id', 'invoice_id', 'kind', 'status'] },
  invoices: { table: 'invoices', columns: '*', filters: ['id', 'contact_id', 'status'] },
  appointments: { table: 'appointments', columns: '*', filters: ['id', 'contact_id', 'lead_id', 'status'] },
} as const
export type E2eEntity = keyof typeof ENTITIES

const EXCLUDED_TABLES = /^(agent_|conversation_context|confirmations|messages|conversations|llm_|turns|schema_migrations)/

/** Registered only by the e2e entry point. It refuses to run in production or without the fault gate. */
export function registerE2eRoutes(app: FastifyInstance, deps: { db: Db; clock: Clock }): void {
  if (process.env.NODE_ENV === 'production' || process.env.ASK_AI_E2E_FAULTS !== '1') throw new Error('The e2e routes need ASK_AI_E2E_FAULTS=1 and a non-production NODE_ENV')
  const { db, clock } = deps
  app.get('/__e2e/ping', async () => ({ e2e: true, clock: clock.now().toISOString() }))
  app.get('/__e2e/hash', async () => {
    const exclude = (t: string): boolean => EXCLUDED_TABLES.test(t)
    const tables: Record<string, number> = {}
    for (const [t, rows] of Object.entries(dumpLogicalState(db, { exclude }))) if (t !== 'migrations') tables[t] = rows.length
    return { hash: stateHash(db, { exclude }), tables }
  })
  app.get<{ Params: { entity: string }; Querystring: Record<string, string | undefined> }>('/__e2e/state/:entity', async (req, reply) => {
    const spec = (ENTITIES as Record<string, (typeof ENTITIES)[E2eEntity]>)[req.params.entity]
    if (!spec) return reply.code(404).send({ error: 'unknown_entity' })
    const where: string[] = []
    const params: SqlValue[] = []
    let limit = 200
    for (const [key, raw] of Object.entries(req.query)) {
      if (typeof raw !== 'string' || raw.length > 200) return reply.code(400).send({ error: 'bad_filter' })
      if (key === 'limit') {
        limit = Math.min(500, Math.max(1, Number.parseInt(raw, 10) || 200))
      } else if ((spec.filters as readonly string[]).includes(key)) {
        const values = raw.split(',')
        where.push(`${key} IN (${values.map(() => '?').join(',')})`)
        params.push(...values)
      } else return reply.code(400).send({ error: 'bad_filter' })
    }
    const sql = `SELECT ${spec.columns} FROM ${spec.table}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY id LIMIT ${limit}`
    const items = db.all<Record<string, unknown>>(sql, ...params)
    return { entity: req.params.entity, items, count: items.length }
  })
}
