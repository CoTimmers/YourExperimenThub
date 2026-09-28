import { defineConfig } from 'vitest/config'

// Unit tests for pure client logic. Tests that need browser globals opt in
// per file with `// @vitest-environment jsdom`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    restoreMocks: true,
  },
})
