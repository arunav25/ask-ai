import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const external = process.env.BASE_URL
const port = Number(process.env.E2E_PORT ?? 3987)
const baseURL = external ?? `http://127.0.0.1:${port}`

if (!external && !existsSync(join(__dirname, 'server/dist/main.js'))) {
  throw new Error('server/dist is missing. Run "npm run build" before "npm run test:e2e".')
}

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: external
    ? undefined
    : {
        command: 'node server/dist/main.js',
        url: `${baseURL}/health`,
        reuseExistingServer: false,
        timeout: 30_000,
        env: {
          PORT: String(port),
          HOST: '127.0.0.1',
          ASK_AI_LLM_PROVIDER: 'mock',
          ASK_AI_DATA_DIR: mkdtempSync(join(tmpdir(), 'askai-e2e-')),
          LOG_LEVEL: 'warn',
        },
      },
})
