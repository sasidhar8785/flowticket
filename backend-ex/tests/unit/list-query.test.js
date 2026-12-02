import { describe, expect, it } from 'vitest';
import { likePattern, parseListQuery } from '../../shared/list-query.js';

const options = {
  sorts: { name: 'LOWER(u.name)', created_at: 'u.created_at' },
  defaultSort: 'created_at',
  enums: { status: ['active', 'inactive'] },
  uuids: ['user_id'],
  dates: ['from', 'to'],
};

describe('parseListQuery', () => {
  it('applies defaults and bounds the page size', () => {
    expect(parseListQuery({}, options)).toMatchObject({ page: 1, limit: 25, offset: 0, q: '', orderBy: 'u.created_at DESC' });
    expect(parseListQuery({ limit: '100000', page: '3' }, options)).toMatchObject({ limit: 200, offset: 400, page: 3 });
    expect(parseListQuery({ limit: '0' }, options).limit).toBe(25);
  });

  it('rejects non numeric paging, unknown sorts and enum values with a message', () => {
    expect(parseListQuery({ page: 'x' }, options).error).toMatch(/page/);
    expect(parseListQuery({ limit: '-5' }, options).error).toMatch(/limit/);
    expect(parseListQuery({ sort: 'password_hash' }, options).error).toMatch(/Invalid sort/);
    expect(parseListQuery({ dir: 'sideways' }, options).error).toMatch(/dir/);
    expect(parseListQuery({ status: 'archived' }, options).error).toMatch(/status/);
  });

  it('sorts only by whitelisted expressions', () => {
    expect(parseListQuery({ sort: 'name', dir: 'asc' }, options).orderBy).toBe('LOWER(u.name) ASC');
    expect(parseListQuery({ sort: 'name; DROP TABLE users' }, options).error).toBeTruthy();
  });

  it('validates uuids and dates and the order of a range', () => {
    expect(parseListQuery({ user_id: 'nope' }, options).error).toMatch(/user_id/);
    expect(parseListQuery({ from: 'yesterday' }, options).error).toMatch(/from/);
    expect(parseListQuery({ from: '2026-02-30x' }, options).error).toMatch(/from/);
    expect(parseListQuery({ from: '2026-03-01', to: '2026-02-01' }, options).error).toMatch(/before/);
    expect(parseListQuery({ from: '2026-01-01', to: '2026-01-31T23:59:59Z' }, options).filters).toEqual({ from: '2026-01-01', to: '2026-01-31T23:59:59Z' });
  });

  it('accepts comma separated enum lists and trims the search text', () => {
    const parsed = parseListQuery({ status: 'active,inactive', q: '  vpn  ' }, options);
    expect(parsed.filters.status).toEqual(['active', 'inactive']);
    expect(parsed.q).toBe('vpn');
  });

  it('escapes LIKE wildcards', () => {
    expect(likePattern('50%_off')).toBe('%50\\%\\_off%');
  });
});
