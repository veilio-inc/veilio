import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The Copilot adapter runs `copilot --version` at session start (FR-019).
  test: { environment: 'node', setupFiles: ['./tests/fixtures/copilot-on-path.ts'] },
})
