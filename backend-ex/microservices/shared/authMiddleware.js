// ESM entry point for the CommonJS auth middleware. Kept as a thin re-export so
// there is a single implementation (the previous copy used require() inside an
// ES module and could not even load).
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const middleware = require('./authMiddleware.cjs');

export const {
  authenticateToken,
  requireAdmin,
  requireGlobalAdmin,
  ensureTenantAccess,
  optionalAuth
} = middleware;

export default middleware;
