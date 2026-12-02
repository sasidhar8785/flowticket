// Unit-test config: no database / redis required (the default config's
// tests/setup.js connects to PostgreSQL). Usage:
//   npx vitest run --config vitest.unit.config.js
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // An inline (empty) PostCSS config stops Vite from walking up to the frontend's postcss.config.js, which needs tailwindcss.
  css: { postcss: { plugins: [] } },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/unit/**/*.{test,spec}.{js,ts}'],
    exclude: ['node_modules', 'dist', 'logs', '.cache'],
    testTimeout: 20000,
    // A request to an in-process test server (supertest, random port) is occasionally answered by another program that is
    // bound to the same port on a busy developer machine (Docker/OrbStack forwarders, torrent clients), which shows up as a
    // random empty 404/401. A real bug fails every attempt, so one or two retries do not hide it.
    retry: 2,
    // Placeholder so modules that build a pg Pool at import time can load; unit tests never connect.
    env: { NODE_ENV: 'test', DB_PASSWORD: process.env.DB_PASSWORD || 'unit-test-placeholder' },
  },
});
