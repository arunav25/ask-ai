import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { Run } from '../src/api/client'
import RunCard from '../src/components/RunCard.vue'

const run = (over: Partial<Run>): Run => ({ status: 'completed', steps: [], counts: { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0, awaiting: 0, declined: 0 }, traceId: 't1', ...over })

describe('RunCard', () => {
  it('shows each step with a text status and the verification note', () => {
    const w = mount(RunCard, {
      props: {
        run: run({
          steps: [
            { id: 's1', actionId: 'M01.A01', name: 'Create contact', status: 'succeeded', verified: 'yes', summary: { id: 'contact-1', name: 'Sarah Chen' } },
            { id: 's2', actionId: 'M01.A07', name: 'Assign contact owner', status: 'failed', verified: 'not_available', reason: 'Owner must be an active user.' },
          ],
        }),
      },
    })
    const steps = w.findAll('[data-testid="step"]')
    expect(steps).toHaveLength(2)
    expect(steps[0]!.text()).toContain('Done · verified by a separate read')
    expect(steps[1]!.text()).toContain('Failed')
    expect(steps[1]!.text()).toContain('Owner must be an active user.')
    expect(w.find('details').text()).toContain('Sarah Chen')
  })

  it('offers keyboard operable choices and emits the label', async () => {
    const w = mount(RunCard, { props: { run: run({ status: 'partial', clarification: { question: 'Which?', options: [{ id: 'u1', label: 'Ana Reyes' }] } }) } })
    const b = w.find('button')
    expect(b.text()).toBe('Ana Reyes')
    await b.trigger('click')
    expect(w.emitted('choose')).toEqual([['Ana Reyes']])
  })

  it('renders nothing for a plain answer', () => {
    expect(mount(RunCard, { props: { run: run({ status: 'answered' }) } }).find('[data-testid="run"]').exists()).toBe(false)
  })
})

describe('RunCard confirmation', () => {
  const confirmation = { id: 'k1', token: 't'.repeat(43), status: 'pending' as const, operation: 'Cancel task: 6 records', reasons: ['destructive', 'bulk'], count: 6, examples: [{ id: 't1', label: 'Call Sarah (open)' }], unknownScope: false, expiresAt: 'x' }
  const awaiting = run({ status: 'awaiting_confirmation', confirmation, steps: [{ id: 's1', actionId: 'M06.A10', name: 'Cancel task', status: 'awaiting_confirmation', verified: 'not_available' }] })

  it('shows the count, the reasons and examples that can be opened', () => {
    const w = mount(RunCard, { props: { run: awaiting } })
    expect(w.get('[data-testid="confirmation-count"]').text()).toContain('6 records will change')
    expect(w.text()).toContain('deletes or cancels records')
    expect(w.get('details.confirm-examples').text()).toContain('Call Sarah (open)')
    expect(w.get('[data-testid="step"]').text()).toContain('Waiting for your approval')
  })

  it('has real buttons for Approve and Decline that emit, and a polite status region', async () => {
    const w = mount(RunCard, { props: { run: awaiting } })
    const buttons = w.findAll('.confirm-actions button')
    expect(buttons.map((b) => b.text())).toEqual(['Approve', 'Decline'])
    await buttons[0]!.trigger('click')
    await buttons[1]!.trigger('click')
    expect(w.emitted('approve')).toHaveLength(1)
    expect(w.emitted('decline')).toHaveLength(1)
    expect(w.get('[role="status"]').attributes('aria-live')).toBe('polite')
  })

  it('disables both buttons while a decision is in flight', () => {
    const w = mount(RunCard, { props: { run: awaiting, decision: { state: 'working' } } })
    expect(w.findAll('.confirm-actions button').every((b) => b.attributes('disabled') !== undefined)).toBe(true)
    expect(w.get('[role="status"]').text()).toContain('Working')
  })

  it('removes the buttons and offers a refresh when the preview is stale', async () => {
    const w = mount(RunCard, { props: { run: awaiting, decision: { state: 'stale', message: 'The plan changed.' } } })
    expect(w.find('.confirm-actions').exists()).toBe(false)
    expect(w.get('[role="status"]').text()).toContain('Nothing was changed')
    await w.get('[role="status"] button').trigger('click')
    expect(w.emitted('refresh')).toHaveLength(1)
  })

  it('keeps the buttons after an error so the user can retry', () => {
    const w = mount(RunCard, { props: { run: awaiting, decision: { state: 'error', message: 'Could not reach the server.' } } })
    expect(w.find('.confirm-actions').exists()).toBe(true)
    expect(w.get('[role="status"]').text()).toContain('Could not reach the server.')
  })

  it('shows a per-record result table after the run', () => {
    const w = mount(RunCard, {
      props: {
        run: run({
          status: 'partial',
          steps: [
            { id: 's1', actionId: 'M06.A10', name: 'Cancel task', status: 'succeeded', verified: 'not_available', targets: ['M06:t1'] },
            { id: 's2', actionId: 'M06.A10', name: 'Cancel task', status: 'skipped', verified: 'not_available', targets: ['M06:t2'], reason: 'This record no longer exists.' },
          ],
        }),
      },
    })
    const rows = w.findAll('[data-testid="items"] tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[1]!.text()).toContain('t2')
    expect(rows[1]!.text()).toContain('Skipped')
  })
})

describe('RunCard details and tables', () => {
  it('shows action id, outcome and records inside step details, and the counts', () => {
    const w = mount(RunCard, {
      props: {
        run: run({
          counts: { succeeded: 1, failed: 0, skipped: 0, blocked: 0, pending: 0, awaiting: 0, declined: 0 },
          steps: [{ id: 's1', actionId: 'M06.A10', name: 'Cancel task', status: 'succeeded', outcome: 'written', verified: 'yes', targets: ['M06:t1'] }],
        }),
      },
    })
    const d = w.get('details.step-details')
    expect(d.attributes('open')).toBeUndefined()
    expect(d.text()).toContain('M06.A10')
    expect(d.text()).toContain('written')
    expect(d.text()).toContain('t1')
    expect(w.get('[data-testid="counts"]').text()).toBe('1 done, 0 failed, 0 not run, 0 pending')
  })

  it('collapses long tables after 10 rows and expands on request', async () => {
    const steps = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, actionId: 'M06.A10', name: 'Cancel task', status: 'succeeded' as const, verified: 'not_available' as const, targets: [`M06:t${i}`] }))
    const w = mount(RunCard, { props: { run: run({ steps }) } })
    expect(w.get('table').find('caption').exists()).toBe(true)
    expect(w.findAll('tbody tr')).toHaveLength(10)
    const more = w.get('.table-wrap button')
    expect(more.text()).toBe('Show all 12 rows')
    await more.trigger('click')
    expect(w.findAll('tbody tr')).toHaveLength(12)
    expect(w.get('.table-wrap button').attributes('aria-expanded')).toBe('true')
  })

  it('shows a partial banner with the failed reason and emits askAgain', async () => {
    const w = mount(RunCard, {
      props: {
        run: run({
          status: 'partial',
          counts: { succeeded: 1, failed: 1, skipped: 0, blocked: 0, pending: 0, awaiting: 0, declined: 0 },
          steps: [
            { id: 's1', actionId: 'a', name: 'One', status: 'succeeded', verified: 'yes' },
            { id: 's2', actionId: 'b', name: 'Two', status: 'failed', verified: 'no', reason: 'Not found.' },
          ],
        }),
      },
    })
    const b = w.get('[data-testid="partial"]')
    expect(b.text()).toContain('Two: Not found.')
    expect(b.text()).toContain('Finished work is not repeated')
    await b.get('button').trigger('click')
    expect(w.emitted('askAgain')).toHaveLength(1)
  })

  it('shows a card without a token as read only', () => {
    const c = { id: 'k', status: 'pending' as const, operation: 'Cancel task: 6 records', reasons: ['bulk'], count: 6, examples: [], unknownScope: false, expiresAt: 'x' }
    const w = mount(RunCard, { props: { run: run({ status: 'awaiting_confirmation', confirmation: c }) } })
    expect(w.find('.confirm-actions').exists()).toBe(false)
    expect(w.get('[role="status"]').text()).toContain('already decided')
  })

  it('moves focus to the confirmation heading when the newest card appears', async () => {
    const c = { id: 'k', token: 't'.repeat(43), status: 'pending' as const, operation: 'Cancel task: 6 records', reasons: ['bulk'], count: 6, examples: [], unknownScope: false, expiresAt: 'x' }
    const w = mount(RunCard, { props: { run: run({ status: 'awaiting_confirmation', confirmation: c }), latest: true }, attachTo: document.body })
    await new Promise((r) => setTimeout(r))
    expect(document.activeElement?.textContent).toContain('Cancel task: 6 records')
    w.unmount()
  })
})
