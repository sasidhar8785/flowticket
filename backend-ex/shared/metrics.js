// ESM entry for shared/metrics.cjs (the old copy of this file used `module.exports` and could not load in this
// "type": "module" package). Same exports, one implementation.
import { createRequire } from 'node:module';

const metrics = createRequire(import.meta.url)('./metrics.cjs');

export const {
  metricsMiddleware,
  setupMetricsEndpoint,
  setServiceName,
  recordDbQuery,
  updateDbPoolMetrics,
  updateBusinessMetrics,
  businessMetrics,
  register
} = metrics;
const exported = metrics.metrics;
export { exported as metrics };
export default metrics;
