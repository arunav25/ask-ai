export const LIVE_PROVIDERS = ['gemini', 'openai', 'anthropic'] as const
export type LiveProviderName = (typeof LIVE_PROVIDERS)[number]

export type GateResult = { ok: true; provider: 'mock' } | { ok: true; provider: LiveProviderName; budgetUsd: number } | { ok: false; exit: 2; message: string }

/**
 * The first thing the bench and eval CLIs call. Mock needs nothing. A live run needs a real provider name, a budget
 * the user stated AND the authorization variable, which only the user sets. Nothing here reads a key or touches the network.
 */
export function liveGate(argv: string[], env: NodeJS.ProcessEnv): GateResult {
  const at = argv.indexOf('--provider')
  const provider = at === -1 ? 'mock' : argv[at + 1]
  if (provider === 'mock') return { ok: true, provider: 'mock' }
  if (!(LIVE_PROVIDERS as readonly string[]).includes(provider ?? '')) {
    return { ok: false, exit: 2, message: `unknown provider "${provider ?? ''}". Use mock, or gemini, openai or anthropic for a live run. Live values: unmeasured.` }
  }
  const b = argv.indexOf('--budget-usd')
  const budget = b === -1 ? NaN : Number(argv[b + 1])
  if (!Number.isFinite(budget) || budget <= 0) return { ok: false, exit: 2, message: 'a live run needs --budget-usd <positive number> stated by the user. Live values: unmeasured.' }
  if (env.ASK_AI_BENCH_LIVE_AUTHORIZED !== 'yes') return { ok: false, exit: 2, message: 'a live run needs ASK_AI_BENCH_LIVE_AUTHORIZED=yes, set only by the user. Live values: unmeasured.' }
  return { ok: true, provider: provider as LiveProviderName, budgetUsd: budget }
}
