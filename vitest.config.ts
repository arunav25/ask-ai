import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'server', environment: 'node', testTimeout: 30_000, hookTimeout: 30_000, setupFiles: ['server/test/setup/no-network.ts', 'server/test/setup/temp-dirs.ts'], include: ['server/test/**/*.spec.ts'], exclude: ['**/node_modules/**', '**/*.smoke.spec.ts'] },
      },
      {
        test: {
          name: 'smoke',
          environment: 'node',
          testTimeout: 60_000,
          hookTimeout: 60_000,
          setupFiles: ['server/test/setup/no-network.ts', 'server/test/setup/temp-dirs.ts'],
          include: ['server/test/smoke/**/*.smoke.spec.ts'],
          env: { ASK_AI_SMOKE_REPORT_DIR: 'docs/evidence/smoke-actions' },
        },
      },
      {
        plugins: [vue()],
        test: { name: 'web', environment: 'jsdom', setupFiles: ['server/test/setup/no-network.ts'], include: ['web/test/**/*.spec.ts'] },
      },
    ],
  },
})
