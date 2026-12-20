import type { LoggerOptions } from 'pino'
import { type Redactor, createRedactor, knownSecretValues } from './security/redact.js'

export function loggerOptions(level: string, redactor: Redactor = createRedactor({ secrets: () => knownSecretValues() })): LoggerOptions {
  return {
    level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-api-key"]',
        '*.apiKey',
        '*.ANTHROPIC_API_KEY',
        '*.GEMINI_API_KEY',
        '*.OPENAI_API_KEY',
        'res.headers["set-cookie"]',
      ],
      censor: '[redacted]',
    },
    // Every log object and message passes the shared redactor, including nested fields and error stacks.
    formatters: { log: (o) => redactor.value(o) as Record<string, unknown> },
    hooks: { logMethod(args, method) { return method.apply(this, args.map((a) => (typeof a === 'string' ? redactor.string(a) : a)) as never) } },
    serializers: {
      err: (e: unknown) => redactor.error(e),
      // Method, path without query and request id only. Never the body.
      req: (req: { method?: string; url?: string; id?: string }) => ({
        method: req.method,
        url: req.url?.split('?')[0],
        id: req.id,
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
    },
  }
}
