import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Key derivation and the README's TypeScript check run past vitest's 5 s
    // when the whole suite shares a loaded machine (act's container).
    testTimeout: 30_000,
  },
})
