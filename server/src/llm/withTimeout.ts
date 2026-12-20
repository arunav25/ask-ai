import { type Scheduler, realScheduler } from './scheduler.js'
import { LlmError } from './types.js'

/**
 * Runs fn with an AbortSignal that fires after ms. A parent abort maps to LlmError('aborted'),
 * the deadline to LlmError('timeout').
 */
export async function callWithTimeout<T>(
  ms: number,
  parent: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
  scheduler: Scheduler = realScheduler,
): Promise<T> {
  const ctrl = new AbortController()
  let cancel: (() => void) | undefined
  let onParent: (() => void) | undefined
  const guard = new Promise<never>((_, reject) => {
    cancel = scheduler.setTimer(ms, () => {
      ctrl.abort()
      reject(new LlmError('timeout', `model call exceeded ${ms} ms`, true))
    })
    onParent = () => {
      ctrl.abort()
      reject(new LlmError('aborted', 'model call aborted by caller', false))
    }
    if (parent?.aborted) onParent()
    else parent?.addEventListener('abort', onParent, { once: true })
  })
  try {
    return await Promise.race([fn(ctrl.signal), guard])
  } finally {
    cancel?.()
    if (onParent) parent?.removeEventListener('abort', onParent)
    guard.catch(() => {})
  }
}
