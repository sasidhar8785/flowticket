import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// shared/otel-init.cjs (loaded by shared/simple-metrics.cjs) must stay silent unless OTEL_ENABLED=true and must start the
// OpenTelemetry SDK cleanly when it is. Runs in a child process: the SDK patches http/pg/express on load.
const root = fileURLToPath(new URL('../..', import.meta.url));
const run = (code, env) => spawnSync(process.execPath, ['-e', code], { cwd: root, encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, SERVICE_NAME: 'otel-unit-probe', OTLP_ENDPOINT: 'http://127.0.0.1:1/v1/traces', ...env } });

// Loads the bootstrap, makes one local HTTP request through the instrumented client, then exits.
const probe = `
require('./shared/otel-init.cjs');
const http = require('http');
const server = http.createServer((req, res) => res.end('ok')).listen(0, () => {
  http.get({ port: server.address().port }, (res) => { res.resume(); res.on('end', () => { console.log('HTTP_OK'); server.close(); setTimeout(() => process.exit(0), 200); }); });
});`;

describe('OpenTelemetry bootstrap', () => {
  it('does nothing when OTEL_ENABLED is not set', () => {
    const r = run(probe, {});
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('HTTP_OK');
    expect(r.stdout).not.toContain('OpenTelemetry');
  });

  it('starts the SDK cleanly when OTEL_ENABLED=true (no collector needed)', () => {
    const r = run(probe, { OTEL_ENABLED: 'true' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('OpenTelemetry started for: otel-unit-probe');
    expect(r.stdout).toContain('HTTP_OK');
    expect(r.stderr).not.toMatch(/Failed to initialize|TypeError|is not a constructor/);
  });
});
