import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: { name: 'server', environment: 'node', include: ['server/test/**/*.spec.ts'] },
      },
      {
        plugins: [vue()],
        test: { name: 'web', environment: 'jsdom', include: ['web/test/**/*.spec.ts'] },
      },
    ],
  },
})
