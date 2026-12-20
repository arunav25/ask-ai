import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

const target = `http://127.0.0.1:${process.env.PORT ?? 3000}`

export default defineConfig({
  plugins: [vue()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { proxy: { '/api': target, '/health': target } },
})
