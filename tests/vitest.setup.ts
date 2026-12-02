// Vitest setup for the frontend unit tests (tests/unit and src/**).
// Integration (tests/integration) and e2e (tests/e2e) suites use their own runners; see tests/package.json.
import { afterEach, vi } from 'vitest';

afterEach(() => {
  vi.clearAllMocks();
});
