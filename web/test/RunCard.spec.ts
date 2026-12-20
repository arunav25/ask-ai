import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { Run } from '../src/api/client'
import RunCard from '../src/components/RunCard.vue'

const run = (over: Partial<Run>): Run => ({ status: 'completed', steps: [], counts: { succeeded: 0, failed: 0, skipped: 0, blocked: 0, pending: 0 }, traceId: 't1', ...over })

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
