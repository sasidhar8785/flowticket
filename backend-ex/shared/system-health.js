/**
 * Aggregated health of the platform for Admin > Operations > System health.
 * The gateway owns the service registry (shared/service-registry.cjs), so it asks every service for GET /health
 * and reports what it really answered - nothing is assumed healthy.
 */
export async function probeService(service, url, { fetchImpl = fetch, timeoutMs = 2500, now = Date.now } = {}) {
  const started = now();
  try {
    const response = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
    const latencyMs = now() - started;
    let body = null;
    try { body = await response.json(); } catch { /* health bodies are optional */ }
    const reported = typeof body?.status === 'string' ? body.status.toLowerCase() : null;
    let status = 'up';
    if (!response.ok) status = 'degraded';
    else if (reported && !['healthy', 'ok', 'up', 'running', 'ready'].includes(reported)) status = 'degraded';
    return {
      key: service.key, name: service.name, port: service.port, status, latencyMs,
      httpStatus: response.status, reported,
      detail: status === 'up' ? null : (body?.message || body?.error || `Health check answered ${response.status}${reported ? ` (${reported})` : ''}`),
    };
  } catch (error) {
    return {
      key: service.key, name: service.name, port: service.port, status: 'down', latencyMs: now() - started,
      httpStatus: null, reported: null,
      detail: error?.name === 'TimeoutError' ? `No answer within ${timeoutMs} ms` : `Unreachable (${error?.cause?.code || error?.message || 'connection failed'})`,
    };
  }
}

export async function collectSystemHealth({ services, resolveUrl, selfKey = 'gateway', options = {} }) {
  const results = await Promise.all(services.map((service) => (
    service.key === selfKey
      ? Promise.resolve({ key: service.key, name: service.name, port: service.port, status: 'up', latencyMs: 0, httpStatus: 200, reported: 'healthy', detail: null })
      : probeService(service, resolveUrl(service.key), options)
  )));
  const up = results.filter((r) => r.status === 'up').length;
  const down = results.filter((r) => r.status === 'down').length;
  return {
    status: down === 0 && up === results.length ? 'healthy' : (up === 0 ? 'down' : 'degraded'),
    checkedAt: new Date().toISOString(),
    summary: { total: results.length, up, degraded: results.length - up - down, down },
    uptimeSeconds: Math.round(process.uptime()),
    services: results,
  };
}
