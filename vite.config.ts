// `defineConfig` comes from vitest/config, not vite: the `test` block below is
// vitest's, and vite's own overload does not know about it. Under vitest 2 the
// looser typing let it pass; under 4 it is a type error, which is the honest
// result — this file has always been a vitest config as well as a vite one.
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// Tests that hold the code to a wall-clock limit. The shell oracles load every
// core for minutes and made these fail beside them, so they run after the rest,
// one file at a time. A new test file with a time limit is added here.
const TIMED = [
  'src/lib/localCrypto.test.ts',
  'tests/guard/reading-cost.test.ts',
  'tests/guard/rules-budget.test.ts',
  'tests/guard/scrub.test.ts',
  'tests/guard/search.test.ts',
  'tests/guard/shell-parse.test.ts',
]

// Setting `exclude` replaces vitest's defaults rather than adding to them, so
// the standard entries are repeated here.
const EXCLUDE = [
  '**/node_modules/**',
  '**/dist/**',
  '**/.{idea,git,cache,output,temp}/**',
  // Playwright specs live in e2e/ and match vitest's default spec glob. Left
  // in, vitest would load them and fail on the @playwright/test import.
  'e2e/**',
  // Scratch captures for social posts. Gitignored, Playwright-flavoured,
  // and with siblings that may not exist — collecting them makes a clean
  // local run look broken for a directory that is not part of the project.
  'social/**',
  // Each workspace under packages/ owns a vitest config, and `npm run
  // test:packages` runs them. Without this the root run collects them too,
  // under the app's config — which is not the config they are written
  // against, and quietly doubles the CI time. It also breaks outright:
  // packages/mcp imports `@veilio-inc/cli/store`, which resolves through the
  // CLI's exports map into packages/cli/dist, a directory that exists only
  // after a build.
  'packages/**',
  // The Claude Code guard's own tests import `claude-code/testing`, which
  // exists only under `claude plugin test` (CI runs it). Its pure modules
  // are tested from tests/guard instead.
  'plugins/**',
]

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  test: {
    // Node 22.4+ (we run Node 26) ships an experimental Web Storage global whose
    // dead accessor SHADOWS the localStorage jsdom would otherwise provide, so
    // `window.localStorage` reads as undefined under `@vitest-environment
    // jsdom`. This restores a working in-memory Storage. Safe under the node
    // environment too: it installs only when the global is missing or broken.
    setupFiles: ['./src/test-setup.ts'],
    projects: [
      { extends: true, test: { name: 'main', exclude: [...EXCLUDE, ...TIMED] } },
      {
        extends: true,
        test: {
          name: 'timed',
          include: TIMED,
          exclude: EXCLUDE,
          maxWorkers: 1,
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
})
