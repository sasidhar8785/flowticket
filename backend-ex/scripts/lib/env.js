import os from 'node:os';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';

const require = createRequire(import.meta.url);

export const BACKEND_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const registry = require('../../shared/service-registry.cjs');

/**
 * Load backend-ex/.env (or .env.example defaults when absent) into a plain object. Real environment variables win,
 * so `DB_PORT=5433 npm run migrate` overrides the file.
 */
export function loadEnv() {
  const envFile = path.join(BACKEND_ROOT, '.env');
  const exampleFile = path.join(BACKEND_ROOT, '.env.example');
  const hasEnv = fs.existsSync(envFile);
  // Without a .env, fall back to the documented local-development defaults in .env.example so a fresh
  // checkout still boots (the services refuse to start without DB_PASSWORD etc.).
  const source = hasEnv ? envFile : exampleFile;
  const fromFile = fs.existsSync(source) ? dotenv.parse(fs.readFileSync(source)) : {};
  return { ...fromFile, ...process.env, __ENV_FILE_FOUND: hasEnv ? '1' : '' };
}

/** pg connection settings from DATABASE_URL or DB_* (same defaults as the services). */
export function pgConfig(env = loadEnv()) {
  if (env.DATABASE_URL) {
    return { connectionString: env.DATABASE_URL, ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined };
  }
  return {
    host: env.DB_HOST || 'localhost',
    port: parseInt(env.DB_PORT || '5434', 10),
    database: env.DB_NAME || 'flowticket',
    user: env.DB_USER || 'flowticket',
    password: env.DB_PASSWORD || 'flowticket123',
    ssl: env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  };
}

export function describePg(cfg) {
  if (cfg.connectionString) {
    try {
      const u = new URL(cfg.connectionString);
      return `${u.hostname}:${u.port || 5432}/${u.pathname.slice(1)}`;
    } catch {
      return 'DATABASE_URL';
    }
  }
  return `${cfg.host}:${cfg.port}/${cfg.database}`;
}

/** Environment for one service process: .env + service-specific port variables. */
// Services authenticate to each other's Socket.IO servers (ticket events -> notification/workflow services) with
// SERVICE_KEY. In local development nobody should have to invent one: dev-all hands every child the same key
// (derived per machine, so restarting one service alone keeps it). Production-like environments must configure their own (never auto-generated).
let devServiceKey = null;

export function serviceEnv(svc, env = loadEnv()) {
  const out = { ...env };
  delete out.__ENV_FILE_FOUND;
  out.NODE_ENV = out.NODE_ENV || 'development';
  if ((!out.SERVICE_KEY || out.SERVICE_KEY.length < 32) && ['development', 'test'].includes(out.NODE_ENV.toLowerCase())) {
    // Stable per machine and checkout (NOT a published constant) so a service restarted on its own with
    // run-service.js still shares the key of the others. Development / test only; production must set its own.
    devServiceKey ||= crypto.createHash('sha256')
      .update(`flow-ticket-verse:dev-service-key:${os.hostname()}:${path.dirname(fileURLToPath(import.meta.url))}:${out.JWT_SECRET || ''}`)
      .digest('hex');
    out.SERVICE_KEY = devServiceKey;
  }
  // Per-IP failure throttles are tuned for the internet; on a developer machine every test run, e2e suite and teammate
  // behind the same address shares one bucket, so loosen them (per-ACCOUNT limits are left alone). Explicit values win.
  if (['development', 'test'].includes(out.NODE_ENV.toLowerCase())) {
    const loosen = {
      LOGIN_MAX_FAILURES_PER_IP: '300', RESET_PASSWORD_MAX_FAILURES_PER_IP: '100',
      FORGOT_PASSWORD_MAX_PER_IP: '100', SIGNUP_MAX_PER_IP_PER_HOUR: '100'
    };
    for (const [key, value] of Object.entries(loosen)) if (!out[key]) out[key] = value;
  }
  out.SERVICE_NAME = svc.name;
  const port = registry.servicePort(svc.key, out);
  out.PORT = String(port);
  for (const name of svc.portEnv) out[name] = String(port);
  return out;
}
