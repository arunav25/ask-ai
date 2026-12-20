import { readFileSync, statSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import { AppError } from '../../errors.js'

export const MAX_REPORT_BYTES = 1024 * 1024
const NO_REPORT = 'No benchmark report has been generated yet. Run npm run bench -- --provider mock --publish.'

interface Shape {
  label?: unknown
  meta?: unknown
  mock?: unknown
  live?: unknown
}

/**
 * Serves the latest committed report. The file path is fixed by the server. No part of the request reaches the filesystem,
 * and the query string is ignored.
 */
export function benchmarksRoute(app: FastifyInstance, deps: { file: string }): void {
  app.get('/api/benchmarks/latest', async () => {
    let size: number
    try {
      size = statSync(deps.file).size
    } catch {
      throw new AppError('not_found', NO_REPORT, 404, { code: 'no_report' })
    }
    if (size > MAX_REPORT_BYTES) throw new AppError('internal_error', 'The benchmark report is too large to serve.', 500, { code: 'report_unreadable' })
    let body: Shape
    try {
      body = JSON.parse(readFileSync(deps.file, 'utf8')) as Shape
    } catch {
      throw new AppError('internal_error', 'The benchmark report is not valid JSON.', 500, { code: 'report_unreadable' })
    }
    if (typeof body.label !== 'string' || !body.meta || !body.mock || !body.live) {
      throw new AppError('internal_error', 'The benchmark report has an unexpected shape.', 500, { code: 'report_unreadable' })
    }
    return body
  })
}
