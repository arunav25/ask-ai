export const MIN_SECONDS: number
export const MAX_SECONDS: number
export const MUTATIONS: string[]
export function mmss(seconds: number): string
export function lengthGate(seconds: number, smoke: boolean): { ok: boolean; reason?: string }
export function voiceGate(d: { env: NodeJS.ProcessEnv; platform: string; has(cmd: string): boolean }): { ok: true } | { ok: false; reason: string }
export function parseMutation(raw: string | undefined): string | undefined
