import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { Run } from '../src/api/client'
import RunCard from '../src/components/RunCard.vue'

const base = { succeeded: 47, failed: 3, skipped: 0, blocked: 0, pending: 0, awaiting: 0, declined: 0, cancelled: 0, unconfirmed: 0, retryable: 3 }
const run = (over: Partial<Run> = {}): Run => ({
  status: 'partial',
  confirmationId: 'c1',
  counts: base,
  steps: [{ id: 's1', actionId: 'M01.A07', name: 'Assign contact owner', status: 'failed', verified: 'not_available', reason: 'Timed out.', retryable: true, errorClass: 'transient' }],
  failures: [{ reason: 'Timed out.', class: 'transient', count: 3, retryable: true, action: 'A temporary error. Use "Retry failed" to try again.' }],
  traceId: 'confirm-c1',
  ...over,
})
const find = (w: ReturnType<typeof mount>) => w.find('button.retry-failed')

describe('RunCard recovery', () => {
  it('shows exact counts and a keyboard operable Retry failed button with the number of eligible steps', async () => {
    const w = mount(RunCard, { props: { run: run() } })
    expect(w.get('[data-testid="counts"]').text()).toBe('47 done, 3 failed, 0 not run, 0 pending')
    const b = find(w)
    expect(b.text()).toBe('Retry failed (3)')
    expect(b.element.tagName).toBe('BUTTON')
    await b.trigger('click')
    expect(w.emitted('retryFailed')).toHaveLength(1)
    expect(w.get('[data-testid="failure-actions"]').text()).toContain('3 failed')
  })

  it('hides the button when nothing is safe to retry or the run has no confirmation', () => {
    expect(find(mount(RunCard, { props: { run: run({ counts: { ...base, retryable: 0 } }) } })).exists()).toBe(false)
    expect(find(mount(RunCard, { props: { run: run({ confirmationId: undefined }) } })).exists()).toBe(false)
  })

  it('disables the button while a retry runs, and hides it once it finished', () => {
    const working = mount(RunCard, { props: { run: run(), retry: { state: 'working' } } })
    expect(find(working).attributes('disabled')).toBeDefined()
    expect(working.get('[data-testid="retry-status"]').text()).toBe('Working...')
    expect(find(mount(RunCard, { props: { run: run(), retry: { state: 'done' } } })).exists()).toBe(false)
  })

  it('says when steps were stopped and when a change is unconfirmed', () => {
    const w = mount(RunCard, {
      props: {
        run: run({
          counts: { ...base, succeeded: 5, failed: 1, cancelled: 2, unconfirmed: 1, retryable: 2 },
          steps: [{ id: 's1', actionId: 'M01.A07', name: 'Assign contact owner', status: 'failed', verified: 'not_available', reason: 'Unknown.', unconfirmed: true }],
        }),
      },
    })
    expect(w.get('[data-testid="counts"]').text()).toContain('2 stopped')
    expect(w.get('[data-testid="unconfirmed"]').text()).toContain('may or may not have been saved')
  })
})
