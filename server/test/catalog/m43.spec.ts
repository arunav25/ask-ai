import { beforeEach, describe, expect, it } from 'vitest'
import { type Harness, harness, rel } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })
const chen = 'contact-sarah-chen'

describe('M43 communities', () => {
  it('M43.A01 creates a community with a unique name', async () => {
    const c = await h.ok('M43.A01', { name: 'Alumni', guidelines: 'Be nice' })
    expect(h.repos().communities.get(c.id)).toMatchObject({ name: 'Alumni', guidelines: 'Be nice' })
    await h.reason('M43.A01', { name: 'Alumni' }, 'conflict')
    await h.reason('M43.A01', { name: 'Customer Hub' }, 'conflict')
    await h.invalid('M43.A01', { name: '' }, 'name')
  })

  it('M43.A02 returns channels and the active member count', async () => {
    const c = await h.ok('M43.A02', { communityId: 'comm-customers' })
    expect(c.channels.map((x: { name: string }) => x.name)).toEqual(['announcements', 'general', 'help'])
    expect(c.activeMembers).toBe(3)
  })
  it('M43.A02 rejects unknown communities', async () => {
    await h.reason('M43.A02', { communityId: 'nope' }, 'not_found')
    await h.invalid('M43.A02', {}, 'communityId')
  })

  it('M43.A03 updates the guidelines', async () => {
    const c = await h.ok('M43.A03', { communityId: 'comm-partners', guidelines: 'New rules', expectedVersion: 1 })
    expect(c.version).toBe(2)
    expect(h.repos().communities.get('comm-partners')?.guidelines).toBe('New rules')
  })
  it('M43.A03 rejects stale versions, unknown communities and oversized text', async () => {
    await h.reason('M43.A03', { communityId: 'comm-partners', guidelines: 'x', expectedVersion: 2 }, 'version_conflict')
    await h.reason('M43.A03', { communityId: 'nope', guidelines: 'x' }, 'not_found')
    await h.invalid('M43.A03', { communityId: 'comm-partners', guidelines: 'x'.repeat(4001) }, 'guidelines')
  })

  it('M43.A04 creates a channel with a unique name per community', async () => {
    const ch = await h.ok('M43.A04', { communityId: 'comm-partners', name: 'deals' })
    expect(h.repos().communityChannels.get(ch.id)?.communityId).toBe('comm-partners')
    await h.reason('M43.A04', { communityId: 'comm-partners', name: 'deals' }, 'conflict')
    await h.ok('M43.A04', { communityId: 'comm-customers', name: 'deals' })
  })
  it('M43.A04 rejects unknown communities and blank names', async () => {
    await h.reason('M43.A04', { communityId: 'nope', name: 'x' }, 'not_found')
    await h.invalid('M43.A04', { communityId: 'comm-partners', name: ' ' }, 'name')
  })

  it('M43.A05 joins, retries and reactivates a member who left', async () => {
    const a = await h.ok('M43.A05', { communityId: 'comm-partners', contactId: 'contact-j3-unbooked-2' })
    expect(a).toMatchObject({ created: true, member: { status: 'active', role: 'member' } })
    expect(await h.ok('M43.A05', { communityId: 'comm-partners', contactId: 'contact-j3-unbooked-2' })).toMatchObject({ created: false, member: { id: a.member.id } })
    const back = await h.ok('M43.A05', { communityId: 'comm-customers', contactId: 'contact-unique-omar' })
    expect(back).toMatchObject({ created: true, member: { id: 'cm-omar', status: 'active', leftAt: null } })
    expect(h.repos().communityMembers.count({ communityId: 'comm-customers', contactId: 'contact-unique-omar' })).toBe(1)
  })
  it('M43.A05 rejects unknown ids and archived contacts', async () => {
    await h.reason('M43.A05', { communityId: 'nope', contactId: chen }, 'not_found')
    await h.reason('M43.A05', { communityId: 'comm-partners', contactId: 'nope' }, 'not_found')
    const c = h.repos().contacts.getOrThrow(chen)
    h.repos().contacts.update(c.id, c.version, { archived: true })
    await h.reason('M43.A05', { communityId: 'comm-partners', contactId: chen }, 'invalid_state')
    await h.invalid('M43.A05', { communityId: 'comm-partners' }, 'contactId')
  })

  it('M43.A06 marks the member as left', async () => {
    const m = await h.ok('M43.A06', { communityId: 'comm-customers', contactId: chen })
    expect(m).toMatchObject({ status: 'left', leftAt: rel(0) })
    expect(h.repos().communityMembers.get('cm-chen')?.status).toBe('left')
    expect((await h.ok('M43.A02', { communityId: 'comm-customers' })).activeMembers).toBe(2)
  })
  it('M43.A06 rejects non-members, repeat leaves and unknown ids', async () => {
    await h.reason('M43.A06', { communityId: 'comm-customers', contactId: 'contact-unique-omar' }, 'invalid_state')
    await h.reason('M43.A06', { communityId: 'comm-partners', contactId: 'contact-sarah-okafor' }, 'invalid_state')
    await h.reason('M43.A06', { communityId: 'nope', contactId: chen }, 'not_found')
    await h.invalid('M43.A06', { contactId: chen }, 'communityId')
  })

  it('M43.A07 lets an active member post to a channel', async () => {
    const p = await h.ok('M43.A07', { channelId: 'chan-cust-help', authorContactId: chen, body: 'How do I reset?' })
    expect(p).toMatchObject({ communityId: 'comm-customers', parentPostId: null, status: 'visible', pinned: false })
    expect(h.repos().communityPosts.get(p.id)?.body).toBe('How do I reset?')
  })
  it('M43.A07 rejects non-members, left members, unknown ids and empty bodies', async () => {
    await h.reason('M43.A07', { channelId: 'chan-part-general', authorContactId: 'contact-sarah-okafor', body: 'x' }, 'invalid_state')
    await h.reason('M43.A07', { channelId: 'chan-cust-help', authorContactId: 'contact-unique-omar', body: 'x' }, 'invalid_state')
    await h.reason('M43.A07', { channelId: 'nope', authorContactId: chen, body: 'x' }, 'not_found')
    await h.reason('M43.A07', { channelId: 'chan-cust-help', authorContactId: 'nope', body: 'x' }, 'not_found')
    await h.invalid('M43.A07', { channelId: 'chan-cust-help', authorContactId: chen, body: '' }, 'body')
  })

  it('M43.A08 replies and attaches replies to a reply to the root post', async () => {
    const a = await h.ok('M43.A08', { postId: 'post-1', authorContactId: 'contact-sarah-okafor', body: 'Hi again' })
    expect(a).toMatchObject({ parentPostId: 'post-1', channelId: 'chan-cust-general' })
    const b = await h.ok('M43.A08', { postId: 'post-2', authorContactId: chen, body: 'Thanks!' })
    expect(b.parentPostId).toBe('post-1')
    expect(h.repos().communityPosts.count({ parentPostId: 'post-1' })).toBe(3)
  })
  it('M43.A08 rejects removed parents, non-members and unknown posts', async () => {
    await h.reason('M43.A08', { postId: 'post-removed-1', authorContactId: chen, body: 'x' }, 'invalid_state')
    await h.reason('M43.A08', { postId: 'post-6', authorContactId: 'contact-sarah-okafor', body: 'x' }, 'invalid_state')
    await h.reason('M43.A08', { postId: 'nope', authorContactId: chen, body: 'x' }, 'not_found')
    await h.invalid('M43.A08', { postId: 'post-1', authorContactId: chen }, 'body')
  })

  it('M43.A09 pins and unpins posts', async () => {
    expect((await h.ok('M43.A09', { postId: 'post-1' })).pinned).toBe(true)
    expect(h.repos().communityPosts.get('post-1')?.pinned).toBe(true)
    expect((await h.ok('M43.A09', { postId: 'post-3', pinned: false })).pinned).toBe(false)
  })
  it('M43.A09 enforces the pin limit, root posts and visible posts', async () => {
    await h.ok('M43.A09', { postId: 'post-1' })
    const extra = await h.ok('M43.A07', { channelId: 'chan-cust-general', authorContactId: chen, body: 'More' })
    await h.ok('M43.A09', { postId: extra.id })
    const last = await h.ok('M43.A07', { channelId: 'chan-cust-general', authorContactId: chen, body: 'Even more' })
    await h.reason('M43.A09', { postId: last.id }, 'limit_exceeded')
    await h.reason('M43.A09', { postId: 'post-2' }, 'invalid_state')
    await h.reason('M43.A09', { postId: 'post-removed-1' }, 'invalid_state')
    await h.reason('M43.A09', { postId: 'nope' }, 'not_found')
    await h.reason('M43.A09', { postId: 'post-5', expectedVersion: 4 }, 'version_conflict')
    await h.invalid('M43.A09', { postId: 'post-5', pinned: 'yes' }, 'pinned')
  })

  it('M43.A10 removes a reported post and keeps its replies', async () => {
    const reply = await h.ok('M43.A08', { postId: 'post-reported-1', authorContactId: chen, body: 'Report sent' })
    const p = await h.ok('M43.A10', { postId: 'post-reported-1', reason: 'spam confirmed' })
    expect(p).toMatchObject({ status: 'removed', removedAt: rel(0) })
    expect(h.repos().communityPosts.get('post-reported-1')?.reportReason).toBe('spam confirmed')
    expect(h.repos().communityPosts.get(reply.id)?.status).toBe('visible')
    expect((await h.ok('M43.A10', { postId: 'post-reported-1' })).version).toBe(p.version)
  })
  it('M43.A10 refuses unreported posts, stale versions and unknown posts', async () => {
    await h.reason('M43.A10', { postId: 'post-1' }, 'invalid_state')
    expect(h.repos().communityPosts.get('post-1')?.status).toBe('visible')
    await h.reason('M43.A10', { postId: 'post-reported-1', expectedVersion: 3 }, 'version_conflict')
    await h.reason('M43.A10', { postId: 'nope' }, 'not_found')
    await h.invalid('M43.A10', { postId: 'post-reported-1', reason: '' }, 'reason')
  })
})
