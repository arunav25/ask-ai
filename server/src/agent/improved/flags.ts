import type { Config } from '../../config.js'

/** One switch per optimization. All off is the baseline. */
export interface ImprovedFlags {
  contextRetrieval: boolean
  selectiveSchemas: boolean
  boundedWidening: boolean
  concurrentReads: boolean
  /** Stable catalog metadata, keyed by registry version. */
  catalogCache: boolean
  /** Read results, scoped to a workspace and cleared by writes. */
  dataCache: boolean
}
export const BASELINE_FLAGS: Readonly<ImprovedFlags> = {
  contextRetrieval: false,
  selectiveSchemas: false,
  boundedWidening: false,
  concurrentReads: false,
  catalogCache: false,
  dataCache: false,
}
export const ALL_FLAGS: Readonly<ImprovedFlags> = {
  contextRetrieval: true,
  selectiveSchemas: true,
  boundedWidening: true,
  concurrentReads: true,
  catalogCache: true,
  dataCache: true,
}

export interface Tuning {
  /** Actions that get a full schema. The rest get a one-line stub. */
  fullSchemaK: number
  /** Widening rounds before the request is reported as a miss. Hard maximum 2. */
  widenRounds: number
  /** Extra candidates added per round. */
  widenExtra: number
  /** A top score below this is uncertain coverage. */
  lowTopScore: number
  /** Two modules whose best scores differ by less than this fraction are a tie. */
  tieMargin: number
  readConcurrency: number
  cacheTtlMs: number
  cacheMaxEntries: number
  /** Share of query terms the catalog must know for a miss (rather than unsupported). */
  missCoverage: number
}
export const MAX_WIDEN_ROUNDS = 2
export const MAX_READ_CONCURRENCY = 8
export const DEFAULT_TUNING: Readonly<Tuning> = {
  fullSchemaK: 4,
  widenRounds: 1,
  widenExtra: 6,
  lowTopScore: 3,
  tieMargin: 0.05,
  readConcurrency: 4,
  cacheTtlMs: 5000,
  cacheMaxEntries: 500,
  missCoverage: 0.5,
}

type FlagConfig = Partial<
  Pick<
    Config,
    | 'ASK_AI_IMPROVED'
    | 'ASK_AI_OPT_CONTEXT_RETRIEVAL'
    | 'ASK_AI_OPT_SELECTIVE_SCHEMAS'
    | 'ASK_AI_OPT_BOUNDED_WIDENING'
    | 'ASK_AI_OPT_CONCURRENT_READS'
    | 'ASK_AI_OPT_CACHE'
    | 'ASK_AI_OPT_DATA_CACHE'
    | 'ASK_AI_READ_CONCURRENCY'
    | 'ASK_AI_FULL_SCHEMA_K'
    | 'ASK_AI_WIDEN_ROUNDS'
    | 'ASK_AI_CACHE_TTL_MS'
    | 'ASK_AI_CACHE_MAX_ENTRIES'
  >
>

/**
 * Master switch first, then each ASK_AI_OPT_* variable overrides it. ASK_AI_OPT_CACHE sets both caches
 * unless ASK_AI_OPT_DATA_CACHE is also given. A per-call override wins over the environment.
 * Nothing else in the feature reads the environment.
 */
export function resolveFlags(cfg: FlagConfig, override: Partial<ImprovedFlags> = {}): { flags: ImprovedFlags; tuning: Tuning } {
  const master = cfg.ASK_AI_IMPROVED ?? false
  const pick = (v: boolean | undefined, fallback: boolean) => v ?? fallback
  const cache = pick(cfg.ASK_AI_OPT_CACHE, master)
  const env: ImprovedFlags = {
    contextRetrieval: pick(cfg.ASK_AI_OPT_CONTEXT_RETRIEVAL, master),
    selectiveSchemas: pick(cfg.ASK_AI_OPT_SELECTIVE_SCHEMAS, master),
    boundedWidening: pick(cfg.ASK_AI_OPT_BOUNDED_WIDENING, master),
    concurrentReads: pick(cfg.ASK_AI_OPT_CONCURRENT_READS, master),
    catalogCache: cache,
    dataCache: pick(cfg.ASK_AI_OPT_DATA_CACHE, cache),
  }
  const defined = Object.fromEntries(Object.entries(override).filter(([, v]) => v !== undefined)) as Partial<ImprovedFlags>
  const tuning: Tuning = {
    ...DEFAULT_TUNING,
    fullSchemaK: cfg.ASK_AI_FULL_SCHEMA_K ?? DEFAULT_TUNING.fullSchemaK,
    widenRounds: Math.min(MAX_WIDEN_ROUNDS, cfg.ASK_AI_WIDEN_ROUNDS ?? DEFAULT_TUNING.widenRounds),
    readConcurrency: Math.min(MAX_READ_CONCURRENCY, Math.max(1, cfg.ASK_AI_READ_CONCURRENCY ?? DEFAULT_TUNING.readConcurrency)),
    cacheTtlMs: cfg.ASK_AI_CACHE_TTL_MS ?? DEFAULT_TUNING.cacheTtlMs,
    cacheMaxEntries: cfg.ASK_AI_CACHE_MAX_ENTRIES ?? DEFAULT_TUNING.cacheMaxEntries,
  }
  return { flags: { ...env, ...defined }, tuning }
}
