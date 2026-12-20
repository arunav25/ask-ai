import { z } from 'zod'
import { type CommunityMember, type CommunityPost, MAX_PINNED_PER_CHANNEL, MEMBER_ROLES, COMMUNITY_MEMBER_STATUSES, POST_STATUSES } from '../domain/batchG.js'
import { ActionError, defineAction, defineModule } from '../registry/types.js'
import { checkVersion, id, invalid, kit, need, patch, tx, ver } from './_kit.js'

const M = 'M43'
type Repos = ReturnType<typeof kit>['r']
const name = z.string().trim().min(1).max(200)
const body = z.string().trim().min(1).max(4000)
const communityOut = z.object({ id: z.string(), version: z.number().int(), name: z.string(), description: z.string(), guidelines: z.string() })
const channelOut = z.object({ id: z.string(), version: z.number().int(), communityId: z.string(), name: z.string() })
const memberOut = z.object({
  id: z.string(), version: z.number().int(), communityId: z.string(), contactId: z.string(), role: z.enum(MEMBER_ROLES),
  status: z.enum(COMMUNITY_MEMBER_STATUSES), joinedAt: z.string(), leftAt: z.string().nullable(),
})
const postOut = z.object({
  id: z.string(), version: z.number().int(), communityId: z.string(), channelId: z.string(), authorContactId: z.string(), parentPostId: z.string().nullable(),
  body: z.string(), pinned: z.boolean(), reported: z.boolean(), status: z.enum(POST_STATUSES), removedAt: z.string().nullable(),
})
const toMember = (m: CommunityMember) => ({ id: m.id, version: m.version, communityId: m.communityId, contactId: m.contactId, role: m.role, status: m.status, joinedAt: m.joinedAt, leftAt: m.leftAt })
const toPost = (p: CommunityPost) => ({
  id: p.id, version: p.version, communityId: p.communityId, channelId: p.channelId, authorContactId: p.authorContactId, parentPostId: p.parentPostId,
  body: p.body, pinned: p.pinned, reported: p.reported, status: p.status, removedAt: p.removedAt,
})

function requireActiveMember(r: Repos, communityId: string, contactId: string): void {
  need(r.contacts, contactId, 'authorContactId')
  const m = r.communityMembers.find({ communityId, contactId })
  if (m?.status !== 'active') throw invalid('not_a_member', 'The author is not an active member of this community.')
}

export default defineModule({
  id: M,
  name: 'Communities',
  description: 'Operate discussion spaces and moderate content.',
  actions: [
    defineAction({
      id: 'M43.A01', moduleId: M, name: 'Create community',
      description: 'Create a community with a unique name, optional description and guidelines.',
      input: z.strictObject({ name, description: z.string().max(2000).optional(), guidelines: z.string().max(4000).optional() }),
      output: communityOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = r.communities.insert({ name: input.name, description: input.description ?? '', guidelines: input.guidelines ?? '' })
          return { id: c.id, version: c.version, name: c.name, description: c.description, guidelines: c.guidelines }
        })
      },
    }),
    defineAction({
      id: 'M43.A02', moduleId: M, name: 'Get community details',
      description: 'Get one community with its channels and active member count.',
      input: z.strictObject({ communityId: id }),
      output: communityOut.extend({ channels: z.array(channelOut), activeMembers: z.number().int() }),
      effects: ['read'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        const c = need(r.communities, input.communityId, 'communityId')
        return {
          id: c.id, version: c.version, name: c.name, description: c.description, guidelines: c.guidelines,
          channels: r.communityChannels.list({ where: { communityId: c.id }, orderBy: 'name' }).map((ch) => ({ id: ch.id, version: ch.version, communityId: ch.communityId, name: ch.name })),
          activeMembers: r.communityMembers.count({ communityId: c.id, status: 'active' }),
        }
      },
    }),
    defineAction({
      id: 'M43.A03', moduleId: M, name: 'Update community guidelines',
      description: 'Replace the guidelines text of a community.',
      input: z.strictObject({ communityId: id, guidelines: z.string().max(4000), expectedVersion: ver }),
      output: communityOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.communities, input.communityId, 'communityId')
          checkVersion(c, input.expectedVersion)
          const u = patch(r.communities, c, input.expectedVersion, { guidelines: input.guidelines })
          return { id: u.id, version: u.version, name: u.name, description: u.description, guidelines: u.guidelines }
        })
      },
    }),
    defineAction({
      id: 'M43.A04', moduleId: M, name: 'Create discussion channel',
      description: 'Create a discussion channel inside a community. Names are unique per community.',
      input: z.strictObject({ communityId: id, name }),
      output: channelOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.communities, input.communityId, 'communityId')
          const ch = r.communityChannels.insert({ communityId: c.id, name: input.name })
          return { id: ch.id, version: ch.version, communityId: ch.communityId, name: ch.name }
        })
      },
    }),
    defineAction({
      id: 'M43.A05', moduleId: M, name: 'Join community',
      description: 'Add a contact as an active member of a community. A member who left is reactivated.',
      input: z.strictObject({ communityId: id, contactId: id }),
      output: z.object({ member: memberOut, created: z.boolean() }),
      effects: ['write'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.communities, input.communityId, 'communityId')
          const contact = need(r.contacts, input.contactId, 'contactId')
          if (contact.archived) throw invalid('contact_archived', 'An archived contact cannot join.')
          const m = r.communityMembers.find({ communityId: c.id, contactId: contact.id })
          if (!m) return { member: toMember(r.communityMembers.insert({ communityId: c.id, contactId: contact.id, role: 'member', status: 'active', joinedAt: iso(), leftAt: null })), created: true }
          if (m.status === 'active') return { member: toMember(m), created: false }
          return { member: toMember(r.communityMembers.update(m.id, m.version, { status: 'active', joinedAt: iso(), leftAt: null })), created: true }
        })
      },
    }),
    defineAction({
      id: 'M43.A06', moduleId: M, name: 'Leave community',
      description: 'Mark a community member as having left, ending their posting rights.',
      input: z.strictObject({ communityId: id, contactId: id }),
      output: memberOut,
      // destructive: ends the contact's membership and posting rights.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const c = need(r.communities, input.communityId, 'communityId')
          need(r.contacts, input.contactId, 'contactId')
          const m = r.communityMembers.find({ communityId: c.id, contactId: input.contactId })
          if (m?.status !== 'active') throw invalid('not_a_member', 'The contact is not an active member.')
          return toMember(r.communityMembers.update(m.id, m.version, { status: 'left', leftAt: iso() }))
        })
      },
    }),
    defineAction({
      id: 'M43.A07', moduleId: M, name: 'Create community post',
      description: 'Create a top-level post in a community channel on behalf of an active member.',
      input: z.strictObject({ channelId: id, authorContactId: id, body }),
      output: postOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const ch = need(r.communityChannels, input.channelId, 'channelId')
          requireActiveMember(r, ch.communityId, input.authorContactId)
          return toPost(r.communityPosts.insert({
            communityId: ch.communityId, channelId: ch.id, authorContactId: input.authorContactId, parentPostId: null, body: input.body,
            pinned: false, reported: false, reportReason: null, status: 'visible', removedAt: null,
          }))
        })
      },
    }),
    defineAction({
      id: 'M43.A08', moduleId: M, name: 'Reply to community post',
      description: 'Reply to an existing, visible community post. Replies to replies attach to the root post.',
      input: z.strictObject({ postId: id, authorContactId: id, body }),
      output: postOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const parent = need(r.communityPosts, input.postId, 'postId')
          if (parent.status === 'removed') throw invalid('parent_removed', 'The post was removed.')
          const root = parent.parentPostId ? need(r.communityPosts, parent.parentPostId, 'postId') : parent
          requireActiveMember(r, root.communityId, input.authorContactId)
          return toPost(r.communityPosts.insert({
            communityId: root.communityId, channelId: root.channelId, authorContactId: input.authorContactId, parentPostId: root.id, body: input.body,
            pinned: false, reported: false, reportReason: null, status: 'visible', removedAt: null,
          }))
        })
      },
    }),
    defineAction({
      id: 'M43.A09', moduleId: M, name: 'Pin community post',
      description: 'Pin or unpin a visible top-level post. A channel holds at most three pinned posts.',
      input: z.strictObject({ postId: id, pinned: z.boolean().default(true), expectedVersion: ver }),
      output: postOut,
      effects: ['write'],
      async execute(input, ctx) {
        const { r } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.communityPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          if (p.parentPostId) throw invalid('reply_not_pinnable', 'Only top-level posts can be pinned.')
          if (p.status !== 'visible') throw invalid('post_removed', 'A removed post cannot be pinned.')
          if (p.pinned === input.pinned) return toPost(p)
          if (input.pinned && r.communityPosts.count({ channelId: p.channelId, pinned: true }) >= MAX_PINNED_PER_CHANNEL) {
            throw new ActionError('limit_exceeded', `A channel can hold at most ${MAX_PINNED_PER_CHANNEL} pinned posts.`, { limit: MAX_PINNED_PER_CHANNEL })
          }
          return toPost(patch(r.communityPosts, p, input.expectedVersion, { pinned: input.pinned }))
        })
      },
    }),
    defineAction({
      id: 'M43.A10', moduleId: M, name: 'Remove reported post',
      description: 'Remove a post that has been reported. Its replies stay. Unreported posts cannot be removed.',
      input: z.strictObject({ postId: id, reason: z.string().trim().min(1).max(500).optional(), expectedVersion: ver }),
      output: postOut,
      // destructive: takes the post away from the community.
      effects: ['destructive'],
      async execute(input, ctx) {
        const { r, iso } = kit(ctx)
        return tx(ctx, () => {
          const p = need(r.communityPosts, input.postId, 'postId')
          checkVersion(p, input.expectedVersion)
          if (p.status === 'removed') return toPost(p)
          if (!p.reported) throw invalid('not_reported', 'Only a reported post can be removed.')
          return toPost(patch(r.communityPosts, p, input.expectedVersion, { status: 'removed', removedAt: iso(), pinned: false, ...(input.reason !== undefined && { reportReason: input.reason }) }))
        })
      },
    }),
  ],
})
