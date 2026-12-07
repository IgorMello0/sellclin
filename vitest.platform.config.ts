import { defineConfig } from 'vitest/config'
import path from 'node:path'
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  esbuild: { jsx: 'automatic' },
  test: { environment: 'jsdom', include: ['src/pages/platform-onboarding.test.tsx', 'src/pages/platform-details.test.tsx'], pool: 'threads', maxWorkers: 1, minWorkers: 1 },
})
