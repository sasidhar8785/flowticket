import { describe, it, expect } from 'vitest';
import { resolveRange, getCoreMetrics } from '../../shared/ticket-metrics.js';

const NOW = Date.parse('2026-12-02T08:00:00Z');

describe('resolveRange', () => {
  it('maps presets to a rolling window and a label', () => {
    expect(resolveRange('30d', NOW)).toMatchObject({ key: '30d', label: 'Last 30 days', hours: 720 });
    expect(resolveRange('30d', NOW).since.toISOString()).toBe('2026-11-02T08:00:00.000Z');
    expect(resolveRange('24h', NOW)).toMatchObject({ key: '24h', label: 'Last 24 hours' });
    expect(resolveRange('1y', NOW).label).toBe('Last 12 months');
    expect(resolveRange('all', NOW)).toMatchObject({ key: 'all', since: null });
  });

  it('falls back to 30 days for unknown input and accepts custom windows', () => {
    expect(resolveRange('nonsense', NOW).key).toBe('30d');
    const custom = resolveRange({ from: '2026-11-01T00:00:00Z', to: '2026-11-15T00:00:00Z' }, NOW);
    expect(custom.key).toBe('custom');
    expect(custom.until.toISOString()).toBe('2026-11-15T00:00:00.000Z');
  });
});

describe('getCoreMetrics', () => {
  it('derives rates from counts and returns null instead of inventing numbers', async () => {
    const rows = [
      { total: 100, open_now: 12, unassigned_open: 3, resolved_total: 80 },
      { created: 40, open_in_period: 10, resolved: 28, cancelled: 2, res_n: 28, res_avg_h: '18.84', res_med_h: '4.2', fr_n: 30, fr_avg_h: '2.345', fr_med_h: '0.5' },
      { total: 0, resolution_met: 0, first_response_met: 0, missed_any: 0 },
      { good: 0, neutral: 0, bad: 0 },
    ];
    const db = { query: async () => ({ rows: [rows.shift()] }) };
    const m = await getCoreMetrics(db, 'tenant', '7d');
    expect(m.tickets).toMatchObject({ totalAllTime: 100, openNow: 12, created: 40, resolved: 28, resolutionRate: 70 });
    expect(m.resolution).toEqual({ count: 28, avgHours: 18.8, medianHours: 4.2 });
    expect(m.firstResponse.avgHours).toBe(2.35);
    expect(m.sla.resolutionCompliance).toBeNull();
    expect(m.csat.percent).toBeNull();
  });
});
