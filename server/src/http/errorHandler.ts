import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { createRedactor, knownSecretValues } from '../security/redact.js'
import { AppError, type ErrorCode } from '../errors.js'

function body(code: ErrorCode, message: string, details?: unknown) {
  return { error: { code, message, ...(details === undefined ? {} : { details }) } }
}

const redactor = createRedactor({ secrets: knownSecretValues() })

export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | AppError, req: FastifyRequest, reply: FastifyReply) => {
    if (err instanceof AppError) {
      req.log.info({ code: err.code, status: err.status }, 'request failed')
      return reply.status(err.status).send(body(err.code, err.message, err.details))
    }
    const status = (err as FastifyError).statusCode
    if (status === 413) return reply.status(413).send(body('payload_too_large', 'Request body is too large'))
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.status(400).send(body('validation_error', 'Invalid request'))
    }
    req.log.error({ err: redactor.error(err) }, 'unhandled error')
    return reply.status(500).send(body('internal_error', 'Internal server error'))
  })
  app.setNotFoundHandler((_req, reply) => reply.status(404).send(body('not_found', 'Route not found')))
}
