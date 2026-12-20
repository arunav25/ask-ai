import type { FastifyInstance } from 'fastify'

export function healthRoute(app: FastifyInstance, version: string): void {
  app.get('/health', async () => ({ status: 'ok', version }))
}
