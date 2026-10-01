import { defineConfig } from 'vitest/config'

// Unit tests for pure client logic. Tests that need browser globals opt in
// per file with `// @vitest-environment jsdom`.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    restoreMocks: true,
    // Half the cores: with one worker per core, jsdom workers time out at
    // start-up on a loaded machine (seen locally under WSL), and the run
    // competes with Docker builds for CPU and memory.
    maxWorkers: '50%',
  },
})
