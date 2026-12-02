import { describe } from 'vitest';

/**
 * Live-stack tests exercise a RUNNING backend (gateway + services + Postgres):
 *
 *   docker compose up -d postgres redis && npm run migrate && npm run seed
 *   npm run dev:all        # in another terminal
 *   npm test
 *
 * `describeLive` skips (with a notice) when the gateway does not answer /health.
 */
export const API_GATEWAY_URL = process.env.API_GATEWAY_URL || 'http://localhost:3080';

async function gatewayReachable() {
  try {
    const res = await fetch(`${API_GATEWAY_URL}/health`, { signal: AbortSignal.timeout(1500) });
    return res.status < 500;
  } catch {
    return false;
  }
}

export const liveStackAvailable = await gatewayReachable();
export const describeLive = liveStackAvailable ? describe : describe.skip;

if (!liveStackAvailable) {
  console.warn(`\n[tests] Live-stack tests SKIPPED: gateway not reachable at ${API_GATEWAY_URL} (start it with "npm run dev:all")\n`);
}
