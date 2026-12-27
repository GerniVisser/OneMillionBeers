import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    env: { IDENTITY_HASH_KEY: 'test-identity-key-at-least-32-chars-long' },
    passWithNoTests: true,
    testTimeout: 120000,
    hookTimeout: 120000,
    // Run integration tests sequentially to avoid container conflicts
    pool: 'forks',
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
  },
})
