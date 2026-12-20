import { beforeEach, describe, it } from 'vitest'
import { type Harness, harness } from './_harnessG.js'

let h: Harness
beforeEach(() => { h = harness() })

describe('input_invalid with field paths', () => {
  it('M40.A09 publish course', async () => {
    await h.invalid('M40.A09', {}, 'courseId')
    await h.invalid('M40.A09', { courseId: '' }, 'courseId')
  })
  it('M41.A09 publish lesson', async () => {
    await h.invalid('M41.A09', {}, 'lessonId')
    await h.invalid('M41.A09', { lessonId: '' }, 'lessonId')
  })
  it('M42.A05 suspend enrollment', async () => {
    await h.invalid('M42.A05', {}, 'enrollmentId')
    await h.invalid('M42.A05', { enrollmentId: '' }, 'enrollmentId')
  })
  it('M45.A02 send review request', async () => {
    await h.invalid('M45.A02', {}, 'requestId')
    await h.invalid('M45.A02', { requestId: '' }, 'requestId')
  })
  it('M45.A07 get review details', async () => {
    await h.invalid('M45.A07', {}, 'reviewId')
    await h.invalid('M45.A07', { reviewId: '' }, 'reviewId')
  })
  it('M46.A09 publish listing', async () => {
    await h.invalid('M46.A09', {}, 'listingId')
    await h.invalid('M46.A09', { listingId: '' }, 'listingId')
  })
})
