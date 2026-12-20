import { z } from 'zod'
import { defineAction, defineModule } from '../registry/types.js'
import { mustFind, read } from './_shared/errors.js'
import { likeContains, paginate } from './_shared/page.js'
import { idSchema, pageInput, pageOutput } from './_shared/schemas.js'

const M = 'M48'
const userOut = z
  .object({ id: z.string(), name: z.string(), email: z.string(), role: z.string(), active: z.boolean() })
  .strict()

const A02 = defineAction({
  id: 'M48.A02',
  moduleId: M,
  name: 'Get user profile',
  description: 'Returns one platform user with role and active state. Use when: checking who a user is, confirming a rep is active. Returns: the user.',
  input: z.object({ id: idSchema }).strict(),
  output: userOut,
  effects: ['read'],
  execute: (i, ctx) =>
    read(ctx, (s) => {
      const u = mustFind(s.repos.users, i.id, 'User')
      return { id: u.id, name: u.name, email: u.email, role: u.role, active: u.active }
    }),
})

const A03 = defineAction({
  id: 'M48.A03',
  moduleId: M,
  name: 'List users',
  description: 'Lists platform users (sales reps, managers) by name or email text, active only by default. Use when: finding a user or rep by name; resolving an owner, assignee or rep name to a user id before assigning an owner. Returns: a page of users with ids; empty list when nothing matches.',
  input: z
    .object({
      query: z.string().trim().min(1).max(200).optional(),
      activeOnly: z.boolean().default(true),
      ...pageInput,
    })
    .strict(),
  output: pageOutput(userOut),
  effects: ['read'],
  execute: (i, ctx) =>
    read(ctx, (s) => {
      const where = ['u.workspace_id = ?']
      const params: (string | number)[] = [s.ws]
      if (i.activeOnly) where.push('u.active = 1')
      if (i.query) {
        where.push("(u.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')")
        params.push(likeContains(i.query), likeContains(i.query))
      }
      return paginate(
        s,
        {
          select: 'u.id, u.name, u.email, u.role, u.active',
          from: 'users u',
          where: where.join(' AND '),
          params,
          order: 'u.name, u.id',
          map: (r) => ({ id: r.id as string, name: r.name as string, email: r.email as string, role: r.role as string, active: r.active === 1 }),
        },
        i,
      )
    }),
})

export default defineModule({
  id: M,
  name: 'Users',
  description: 'Platform user accounts: look up users and reps by name.',
  actions: [A02, A03],
})
