import { LlmError } from './types.js'

/** Runs fn with an AbortSignal that fires after ms or when parent aborts. Maps abort to LlmError('timeout'). */
export async function callWithTimeout<T>(
  ms: number,
  parent: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const onParent = () => ctrl.abort()
  parent?.addEventListener('abort', onParent, { once: true })
  if (parent?.aborted) ctrl.abort()
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort()
      reject(new LlmError('timeout', `model call exceeded ${ms} ms`, true))
    }, ms)
    ctrl.signal.addEventListener('abort', () => reject(new LlmError('timeout', 'model call aborted', true)), {
      once: true,
    })
  })
  try {
    return await Promise.race([fn(ctrl.signal), timeout])
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort', onParent)
  }
}
