import { describe, it, expect, beforeAll } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

let csat;
beforeAll(async () => { csat = await import('../../shared/csat.js'); });

const TICKET = { id: 'TICK-042', tenant_id: '10000000-0000-0000-0000-000000000001' };
const tokenOf = (link) => new URL(link).searchParams.get('token');

describe('CSAT signed links', () => {
  it('round-trips ticket and tenant', () => {
    const token = csat.signCsatToken({ ticketId: TICKET.id, tenantId: TICKET.tenant_id });
    expect(csat.verifyCsatToken(token)).toMatchObject({ ok: true, ticketId: 'TICK-042', tenantId: TICKET.tenant_id });
  });

  it('rejects a tampered payload or signature', () => {
    const token = csat.signCsatToken({ ticketId: TICKET.id, tenantId: TICKET.tenant_id });
    const [payload, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ v: 1, tid: 'TICK-999', tn: TICKET.tenant_id, exp: 4102444800 })).toString('base64url');
    expect(csat.verifyCsatToken(`${forged}.${sig}`)).toEqual({ ok: false, reason: 'signature' });
    // Change the FIRST character: it carries six significant bits, so the decoded signature always differs. (Replacing the
    // last characters is flaky: they hold padding bits, so about 1 in 1000 replacements decodes to the same bytes.)
    const flipped = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
    expect(csat.verifyCsatToken(`${payload}.${flipped}`)).toEqual({ ok: false, reason: 'signature' });
  });

  it('rejects malformed input without throwing', () => {
    for (const bad of [undefined, null, '', 'abc', 'a.b.c', '.', 42, 'x'.repeat(2000)]) {
      expect(csat.verifyCsatToken(bad).ok).toBe(false);
    }
  });

  it('expires', () => {
    const now = Date.now();
    const token = csat.signCsatToken({ ticketId: TICKET.id, tenantId: TICKET.tenant_id }, { now, ttlDays: 1 });
    expect(csat.verifyCsatToken(token, { now: now + 23 * 3600 * 1000 }).ok).toBe(true);
    expect(csat.verifyCsatToken(token, { now: now + 25 * 3600 * 1000 })).toEqual({ ok: false, reason: 'expired' });
  });

  it('defaults to a 14 day lifetime and honours CSAT_LINK_TTL_DAYS', () => {
    const now = Date.now();
    const def = csat.verifyCsatToken(csat.signCsatToken({ ticketId: 'T', tenantId: 'X' }, { now }), { now });
    expect(def.exp).toBe(Math.floor(now / 1000) + 14 * 86400);
    const env = { ...process.env, CSAT_LINK_TTL_DAYS: '2' };
    const short = csat.verifyCsatToken(csat.signCsatToken({ ticketId: 'T', tenantId: 'X' }, { now, env }), { now, env });
    expect(short.exp).toBe(Math.floor(now / 1000) + 2 * 86400);
  });

  it('a token signed with another secret is rejected', () => {
    const other = { ...process.env, CSAT_LINK_SECRET: 'z'.repeat(40) };
    const token = csat.signCsatToken({ ticketId: 'T', tenantId: 'X' }, { env: other });
    expect(csat.verifyCsatToken(token).reason).toBe('signature');
    expect(csat.verifyCsatToken(token, { env: other }).ok).toBe(true);
  });

  it('buildCsatLink points at the public page and can pre-select a rating', () => {
    const link = csat.buildCsatLink(TICKET, { baseUrl: 'https://help.example.com/', rating: 'bad' });
    const url = new URL(link);
    expect(url.origin + url.pathname).toBe('https://help.example.com/csat');
    expect(url.searchParams.get('rating')).toBe('bad');
    expect(csat.verifyCsatToken(tokenOf(link))).toMatchObject({ ok: true, ticketId: 'TICK-042' });
    expect(() => csat.buildCsatLink(TICKET, { rating: 'great' })).toThrow();
  });

  it('accepts tenantId as well as tenant_id and returns one link per rating', () => {
    const links = csat.buildCsatLinks({ id: 'TICK-1', tenantId: 'tenant-a' }, { baseUrl: 'http://x' });
    expect(Object.keys(links)).toEqual(['good', 'neutral', 'bad']);
    expect(new URL(links.neutral).searchParams.get('rating')).toBe('neutral');
    expect(csat.verifyCsatToken(tokenOf(links.good)).tenantId).toBe('tenant-a');
  });

  it('email block contains the three links and escapes them', () => {
    const html = csat.csatEmailHtml(TICKET, { baseUrl: 'http://x' });
    expect(html.match(/href="http:\/\/x\/csat\?/g)).toHaveLength(3);
    expect(html).toContain('&amp;rating=good');
  });
});
