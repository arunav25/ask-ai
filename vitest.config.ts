import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'server', environment: 'node', testTimeout: 30_000, hookTimeout: 30_000, setupFiles: ['server/test/setup/no-network.ts'], include: ['server/test/**/*.spec.ts'] },
      },
      {
        plugins: [vue()],
        test: { name: 'web', environment: 'jsdom', setupFiles: ['server/test/setup/no-network.ts'], include: ['web/test/**/*.spec.ts'] },
      },
    ],
  },
})
