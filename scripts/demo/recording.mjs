// Pure helpers of the recorder (scripts/demo/record.mjs). No side effects, so unit tests can import them.
export const MIN_SECONDS = 120
export const MAX_SECONDS = 300

export const MUTATIONS = ['prompt', 'marker', 'count']

/** 245.4 -> "4:05" */
export function mmss(seconds) {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** The length check of a full recording. A smoke run has no length check. */
export function lengthGate(seconds, smoke) {
  if (smoke) return { ok: true }
  if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) return { ok: false, reason: `the length ${mmss(seconds)} is outside ${mmss(MIN_SECONDS)} to ${mmss(MAX_SECONDS)}` }
  return { ok: true }
}

/** Voiceover needs an explicit opt-in, macOS "say" and ffmpeg. Otherwise it is skipped with a reason, never an error. */
export function voiceGate({ env, platform, has }) {
  if (env.ASK_AI_DEMO_VOICE !== '1') return { ok: false, reason: 'ASK_AI_DEMO_VOICE is not 1' }
  if (platform !== 'darwin') return { ok: false, reason: 'it needs macOS "say"' }
  if (!has('say')) return { ok: false, reason: '"say" was not found' }
  if (!has('ffmpeg')) return { ok: false, reason: 'ffmpeg was not found' }
  return { ok: true }
}

/** Rejects a DEMO_MUTATE value that the runner does not know. */
export function parseMutation(raw) {
  if (!raw) return undefined
  if (!MUTATIONS.includes(raw)) throw new Error(`invalid DEMO_MUTATE "${raw}". Use one of: ${MUTATIONS.join(', ')}`)
  return raw
}
