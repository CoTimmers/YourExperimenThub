import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Tests never reach a real service: Prisma loads a developer's
    // backend/.env into the main process (global setup) and the workers inherit
    // it — a local RECOMMENDER_URL then sent test traffic to a running dev
    // recommender. Tests that need one point config at their own stub.
    // The optional Google services are off unless a test turns them on.
    env: {
      RECOMMENDER_URL: '',
      EXECUTOR_URL: '',
      EXECUTOR_TOKEN: '',
      RESEND_API_KEY: '',
      RECAPTCHA_SITE_KEY: '',
      RECAPTCHA_SECRET_KEY: '',
      GA_MEASUREMENT_ID: '',
    },
    // One migrated PostgreSQL template database per run (TEST_DATABASE_URL, or
    // the disposable yeh-test-postgres Docker container); every test file gets
    // its own clone, so integration tests never share rows and stay parallel.
    globalSetup: ['test/setup/global-db.ts'],
    setupFiles: ['test/setup/file-db.ts'],
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
