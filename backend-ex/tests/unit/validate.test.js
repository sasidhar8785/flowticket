import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import {
  ValidationError, validate, parseBody, text, oneOf, uuid, int, num, bool, email, phone, url, isoDate, list, object,
  timeOfDay, timezone, pageParams, sortBy, sortDir, pgErrorToHttp, looksInternal, scrubErrorBody, findUnsafeInput,
  rejectUnsafeInput, createErrorHandler, normalizePagingSearch, uuidParams, LIMITS,
} from '../../shared/validate.js';
import { mapDbInputErrors, watchPool } from '../../shared/db-input-errors.js';

const run = (rule, value, field = 'title') => { try { return { ok: rule(value, field) }; } catch (e) { return { err: e }; } };

describe('shared/validate rules', () => {
  it('text: rejects non-strings instead of coercing them', () => {
    for (const bad of [12345, ['a'], { a: 1 }, true]) {
      const { err } = run(text(), bad);
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.message).toBe('Title must be text.');
      expect(err.field).toBe('title');
    }
  });

  it('text: required, trimmed, bounded, no null bytes or control characters', () => {
    expect(run(text(), '  hello  ').ok).toBe('hello');
    expect(run(text(), '   ').err.message).toBe('Title is required.');
    expect(run(text(), undefined).err.message).toBe('Title is required.');
    expect(run(text({ required: false }), undefined).ok).toBeUndefined();
    expect(run(text({ max: 5 }), 'abcdef').err.message).toMatch(/at most 5 characters/);
    expect(run(text(), 'a\u0000b').err.message).toMatch(/null characters/);
    expect(run(text(), 'a\u0007b').err.message).toMatch(/not allowed/);
  });

  it('text: keeps emoji and joiners, strips right-to-left overrides and zero-width spaces', () => {
    expect(run(text(), '👨‍👩‍👧 family').ok).toBe('👨‍👩‍👧 family');
    expect(run(text(), 'ab‮cd​ef').ok).toBe('abcdef');
  });

  it('text: single-line fields fold line breaks, multiline keeps them', () => {
    expect(run(text(), 'a\nb').ok).toBe('a b');
    expect(run(text({ multiline: true }), 'a\nb').ok).toBe('a\nb');
  });

  it('text: nullable / allowEmpty variants', () => {
    expect(run(text({ required: false, nullable: true, min: 0 }), null).ok).toBeNull();
    expect(run(text({ required: false, nullable: true, min: 0 }), '').ok).toBe('');
  });

  it('oneOf: exact match, string only', () => {
    const r = oneOf(['low', 'high']);
    expect(run(r, 'low', 'priority').ok).toBe('low');
    expect(run(r, 'urgent', 'priority').err.message).toBe('Priority must be one of: low, high.');
    expect(run(r, 5, 'priority').err).toBeInstanceOf(ValidationError);
    expect(run(oneOf(['a'], { required: false }), undefined).ok).toBeUndefined();
    expect(run(oneOf(['asc'], { lower: true }), ' ASC ').ok).toBe('asc');
  });

  it('uuid: shape only, lower-cased; nullable accepts null and empty', () => {
    expect(run(uuid(), '00000000-0000-4000-8000-000000000000', 'assignee_id').ok).toBe('00000000-0000-4000-8000-000000000000');
    expect(run(uuid(), 'not-a-uuid', 'assignee_id').err.message).toBe('Assignee is not a valid id.');
    expect(run(uuid(), { $ne: 1 }).err).toBeInstanceOf(ValidationError);
    expect(run(uuid({ required: false, nullable: true }), '').ok).toBeNull();
    expect(run(uuid({ required: false, nullable: true }), null).ok).toBeNull();
  });

  it('int / num: whole numbers in range, numeric strings allowed, garbage rejected', () => {
    expect(run(int({ min: 1, max: 10 }), 5).ok).toBe(5);
    expect(run(int({ min: 1, max: 10 }), '7').ok).toBe(7);
    for (const bad of [1.5, 'abc', NaN, Infinity, 1e308, true, [], {}]) expect(run(int({ min: 1, max: 10 }), bad).err).toBeInstanceOf(ValidationError);
    expect(run(int({ min: 1, max: 10 }), 11).err.message).toMatch(/between 1 and 10/);
    expect(run(int({ min: 1, max: 10 }), -5).err.message).toMatch(/between 1 and 10/);
    expect(run(num({ min: 0, max: 100 }), '99.5').ok).toBe(99.5);
    expect(run(num({ min: 0, max: 100 }), 1e308).err).toBeInstanceOf(ValidationError);
    expect(run(num({ required: false, nullable: true }), '').ok).toBeNull();
  });

  it('bool: true/false (or the strings), nothing else', () => {
    expect(run(bool(), true).ok).toBe(true);
    expect(run(bool(), 'false').ok).toBe(false);
    expect(run(bool(), 1).err).toBeInstanceOf(ValidationError);
  });

  it('email: format, length, lower case, no markup', () => {
    expect(run(email(), '  Ann.Lee@Example.COM ').ok).toBe('ann.lee@example.com');
    for (const bad of ['abc', 'a@b', 'a b@c.com', '<x>@c.com', '&lt;x&gt;@c.com', 'a@@b.com', '.a@b.com', 'a..b@c.com', 'a@b.c', ['a@b.com'], 5]) {
      expect(run(email(), bad).err, String(bad)).toBeInstanceOf(ValidationError);
    }
    expect(run(email(), `${'a'.repeat(250)}@b.com`).err.message).toMatch(/too long/);
  });

  it('phone and url', () => {
    expect(run(phone(), '+1 (555) 123-4567').ok).toBe('+1 (555) 123-4567');
    expect(run(phone(), 'call me').err).toBeInstanceOf(ValidationError);
    expect(run(url(), 'https://example.com/a?b=1').ok).toBe('https://example.com/a?b=1');
    for (const bad of ['javascript:alert(1)', 'ftp://x.com', 'not a url', 'https://user:pw@example.com', 'https://example.com/\u0000']) {
      expect(run(url(), bad).err, bad).toBeInstanceOf(ValidationError);
    }
  });

  it('isoDate: real calendar dates only', () => {
    expect(run(isoDate(), '2026-03-31').ok).toBe('2026-03-31T00:00:00.000Z');
    expect(run(isoDate(), '2026-03-31T09:30:00Z').ok).toBe('2026-03-31T09:30:00.000Z');
    for (const bad of ['2026-02-31', 'tomorrow', '31/03/2026', 12345, '0001-01-01', '2026-13-01']) expect(run(isoDate(), bad).err, String(bad)).toBeInstanceOf(ValidationError);
    expect(run(isoDate({ required: false, nullable: true }), '').ok).toBeNull();
  });

  it('timeOfDay and timezone', () => {
    expect(run(timeOfDay(), '09:00').ok).toBe('09:00:00');
    expect(run(timeOfDay(), '25:00').err).toBeInstanceOf(ValidationError);
    expect(run(timezone(), 'Europe/Berlin').ok).toBe('Europe/Berlin');
    expect(run(timezone(), 'Mars/Base').err).toBeInstanceOf(ValidationError);
    expect(run(timezone(), '../../etc').err).toBeInstanceOf(ValidationError);
  });

  it('list and object: bounded', () => {
    expect(run(list(text({ max: 5 }), { max: 3 }), ['a', 'b', 'a']).ok).toEqual(['a', 'b']);
    expect(run(list(text(), { max: 2 }), ['a', 'b', 'c']).err.message).toMatch(/at most 2 items/);
    expect(run(list(text()), 'abc').err.message).toMatch(/must be a list/);
    expect(run(list(text()), [{ a: 1 }]).err.field).toBe('title[0]');
    expect(run(list(text(), { min: 1 }), []).err.message).toMatch(/at least 1 item/);
    expect(run(object(), []).err).toBeInstanceOf(ValidationError);
    expect(run(object({ maxKeys: 2 }), { a: 1, b: 2, c: 3 }).err.message).toMatch(/too many/);
    expect(run(object({ maxBytes: 10 }), { a: 'x'.repeat(50) }).err.message).toMatch(/too large/);
  });
});

describe('validate / parseBody schema runner', () => {
  const schema = { title: text({ max: 10 }), priority: oneOf(['low', 'high'], { required: false }) };

  it('keeps only the schema fields (no mass assignment) and leaves unsent optional fields out', () => {
    const out = validate({ title: ' Hi ', role: 'global_admin', tenant_id: 'x', id: 1, created_by: 'x', is_admin: true }, schema);
    expect(out).toEqual({ title: 'Hi' });
    expect(Object.keys(out)).not.toContain('priority');
  });

  it('rejects bodies that are not objects', () => {
    for (const bad of [undefined, null, 'x', [1], 5]) expect(() => validate(bad, schema)).toThrow(ValidationError);
  });

  it('ignores inherited properties (prototype pollution keys do not satisfy a rule)', () => {
    const body = JSON.parse('{"__proto__":{"title":"polluted"}}');
    expect(() => validate(body, schema)).toThrow(/Title is required/);
  });

  it('parseBody answers 400 {success:false,error,field} and returns null', () => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    expect(parseBody({ body: { title: 5 } }, res, schema)).toBeNull();
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Title must be text.', field: 'title' });
  });
});

describe('paging and sorting helpers', () => {
  it('pageParams bounds limit / page / offset', () => {
    expect(pageParams({})).toEqual({ page: 1, limit: 50, offset: 0 });
    expect(pageParams({ limit: '100000000' }, { maxLimit: 100 }).limit).toBe(100);
    expect(pageParams({ limit: '-1' }).limit).toBe(1);
    expect(pageParams({ limit: 'abc' }).limit).toBe(50);
    expect(pageParams({ page: '-5' }).page).toBe(1);
    expect(pageParams({ page: '3', limit: '10' })).toEqual({ page: 3, limit: 10, offset: 20 });
    expect(pageParams({ offset: '-10' }).offset).toBe(0);
    expect(pageParams({ offset: '99999999999' }).offset).toBe(1000000);
    expect(pageParams({ limit: ['5', '6'] }).limit).toBe(5);
  });

  it('sortBy only ever returns a whitelisted column', () => {
    const allowed = { created: 'created_at', title: 't.title' };
    expect(sortBy('title', allowed, 'created_at')).toBe('t.title');
    expect(sortBy('created_at', allowed, 'created_at')).toBe('created_at');
    expect(sortBy('title; DROP TABLE x', allowed, 'created_at')).toBe('created_at');
    expect(sortBy({ $ne: 1 }, allowed, 'created_at')).toBe('created_at');
    expect(sortBy('constructor', allowed, 'created_at')).toBe('created_at');
    expect(sortDir('asc')).toBe('ASC');
    expect(sortDir('sideways')).toBe('DESC');
  });

  it('normalizePagingSearch caps limit and drops garbage, leaves other queries alone', () => {
    expect(normalizePagingSearch('limit=100000000')).toBe('limit=500');
    expect(normalizePagingSearch('limit=1000', { maxLimit: 1000 })).toBe('limit=1000');
    expect(normalizePagingSearch('limit=-1&page=2')).toBe('page=2');
    expect(normalizePagingSearch('limit=abc&q=x')).toBe('q=x');
    expect(normalizePagingSearch('limit[]=1&limit[]=2')).toBe('');
    expect(normalizePagingSearch('limit=10&limit=20')).toBe('');
    expect(normalizePagingSearch('page=1e9')).toBe('');
    expect(normalizePagingSearch('offset=-3')).toBe('');
    expect(normalizePagingSearch('q=a%20b&status=open')).toBe('q=a%20b&status=open');
  });
});

describe('database error mapping', () => {
  it('maps the caller-mistake SQLSTATEs to 400 / 409 with plain messages', () => {
    expect(pgErrorToHttp({ code: '22P02' }).status).toBe(400);
    expect(pgErrorToHttp({ code: '22001' }).message).toMatch(/too long/);
    expect(pgErrorToHttp({ code: '23505' })).toEqual({ status: 409, message: 'That already exists.' });
    expect(pgErrorToHttp({ code: '23503' }).status).toBe(409);
    expect(pgErrorToHttp({ code: '22021' }).message).toMatch(/null characters/);
    expect(pgErrorToHttp({ code: '57014' })).toBeNull();
    expect(pgErrorToHttp(null)).toBeNull();
  });

  it('maps by message text too (the gateway only sees a service response)', () => {
    expect(pgErrorToHttp('invalid input syntax for type uuid: "x"').status).toBe(400);
    expect(pgErrorToHttp('value too long for type character varying(500)').message).toMatch(/too long/);
    expect(pgErrorToHttp('invalid byte sequence for encoding "UTF8": 0x00').message).toMatch(/null characters/);
    expect(pgErrorToHttp('duplicate key value violates unique constraint "x"').status).toBe(409);
  });

  it('looksInternal spots SQL, stack and driver text but not plain sentences', () => {
    for (const t of ['relation "tickets" does not exist', 'syntax error at or near "x"', 'connect ECONNREFUSED 127.0.0.1:5444', "Cannot read properties of undefined (reading 'x')", 'at Object.<anonymous> (/srv/app/server.js:10:5)']) {
      expect(looksInternal(t), t).toBe(true);
    }
    for (const t of ['Title is required.', 'A ticket with this external_id already exists', 'Email is not configured']) expect(looksInternal(t), t).toBe(false);
  });
});

describe('scrubErrorBody (gateway safety net)', () => {
  it('turns a database complaint about input into a plain 400/409 and drops details', () => {
    const out = scrubErrorBody(500, { success: false, error: 'Failed to create ticket', details: 'invalid input syntax for type uuid: "x"' });
    expect(out.status).toBe(400);
    expect(out.body).toEqual({ success: false, error: 'One of the values is in the wrong format (for example an id that is not valid).' });
    expect(out.changed).toBe(true);
    expect(scrubErrorBody(500, { error: 'x', details: 'duplicate key value violates unique constraint "u"' }).status).toBe(409);
  });

  it('replaces raw exception text on a 500 but keeps sentences written for people', () => {
    expect(scrubErrorBody(500, { error: "Cannot read properties of undefined (reading 'a')" }).body.error).toMatch(/Something went wrong/);
    expect(scrubErrorBody(500, { error: 'socket hang up' }).body.error).toMatch(/Something went wrong/);
    expect(scrubErrorBody(500, { error: 'Failed to update user' }).changed).toBe(false);
    expect(scrubErrorBody(500, { error: 'Failed to update user', details: 'boom' }).body).toEqual({ error: 'Failed to update user' });
  });

  it('leaves 4xx and other statuses with plain messages alone', () => {
    const body = { success: false, error: 'Title is required.', field: 'title' };
    expect(scrubErrorBody(400, body)).toMatchObject({ status: 400, body, changed: false });
    expect(scrubErrorBody(503, { success: false, error: 'Email is not configured' }).changed).toBe(false);
    expect(scrubErrorBody(200, { ok: true }).changed).toBe(false);
    expect(scrubErrorBody(500, 'text').changed).toBe(false);
  });
});

describe('unsafe input detection', () => {
  it('finds null bytes, __proto__, constructor.prototype and deep nesting', () => {
    expect(findUnsafeInput({ a: 'x\u0000y' })).toMatch(/null characters/);
    expect(findUnsafeInput({ 'a\u0000': 1 })).toMatch(/null characters/);
    expect(findUnsafeInput(JSON.parse('{"__proto__":{"x":1}}'))).toMatch(/not allowed/);
    expect(findUnsafeInput(JSON.parse('{"a":{"constructor":{"prototype":{"x":1}}}}'))).toMatch(/not allowed/);
    let deep = {}; const root = deep; for (let i = 0; i < 40; i += 1) { deep.n = {}; deep = deep.n; }
    expect(findUnsafeInput(root)).toMatch(/nested too deeply/);
    expect(findUnsafeInput({ a: [1, 'two', { three: 3 }], constructor: 'ok', name: '😀' })).toBeNull();
    expect(findUnsafeInput(null)).toBeNull();
  });

  it('rejectUnsafeInput answers 400 and lets clean requests through', async () => {
    const app = express();
    app.use(express.json());
    app.use(rejectUnsafeInput);
    app.post('/x', (req, res) => res.json({ ok: true }));
    app.use(createErrorHandler({ service: 'test', logger: { error() {} } }));
    expect((await request(app).post('/x').send({ a: 'ok' })).status).toBe(200);
    const bad = await request(app).post('/x').set('content-type', 'application/json').send('{"a":"x\\u0000y"}');
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ success: false, error: 'Text cannot contain null characters.' });
    expect((await request(app).post('/x').set('content-type', 'application/json').send('{"__proto__":{"admin":true}}')).status).toBe(400);
  });
});

describe('createErrorHandler', () => {
  const build = (mw) => {
    const app = express();
    app.use(express.json({ limit: '1kb' }));
    mw?.(app);
    app.post('/boom', () => { throw new Error('select * from secrets: relation "x" does not exist'); });
    app.post('/pg', () => { throw Object.assign(new Error('duplicate key value violates unique constraint "t_name_key"'), { code: '23505' }); });
    app.post('/ok', (req, res) => res.json({ ok: true }));
    const logger = { error: vi.fn() };
    app.use(createErrorHandler({ service: 'test', logger }));
    return { app, logger };
  };

  it('413 with a plain message for a body over the limit', async () => {
    const { app } = build();
    const res = await request(app).post('/ok').send({ a: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect(res.body.error).toMatch(/too large/);
  });

  it('400 with a plain message for broken JSON (no parser text)', async () => {
    const { app } = build();
    const res = await request(app).post('/ok').set('content-type', 'application/json').send('{"a":');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, error: 'The request body is not valid JSON.' });
  });

  it('500 is generic and the detail is logged, never sent', async () => {
    const { app, logger } = build();
    const res = await request(app).post('/boom').send({});
    expect(res.status).toBe(500);
    expect(res.text).not.toMatch(/relation|secrets/);
    expect(res.body.success).toBe(false);
    expect(logger.error).toHaveBeenCalled();
  });

  it('a unique violation that reaches the handler is a 409', async () => {
    const { app } = build();
    const res = await request(app).post('/pg').send({});
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('That already exists.');
  });
});

describe('uuidParams', () => {
  it('answers 404 for a malformed id before the handler runs', async () => {
    const app = express();
    const handler = vi.fn((req, res) => res.json({ id: req.params.id }));
    app.get('/items/:id', handler);
    uuidParams(app, 'id');
    expect((await request(app).get('/items/not-a-uuid')).status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
    expect((await request(app).get('/items/00000000-0000-4000-8000-000000000000')).status).toBe(200);
  });
});

describe('mapDbInputErrors (routes that catch their own database errors)', () => {
  const makePool = () => {
    const failing = (code) => () => Promise.reject(Object.assign(new Error('driver text'), { code }));
    const pool = {
      query: (sql) => (sql === 'BAD_UUID' ? failing('22P02')() : sql === 'DUP' ? failing('23505')() : sql === 'BUG' ? failing('42703')() : sql === 'DOWN' ? failing('57P01')() : Promise.resolve({ rows: [] })),
      connect: async () => ({ query: (sql) => (sql === 'TOO_LONG' ? failing('22001')() : Promise.resolve({ rows: [] })), release() {} }),
    };
    return pool;
  };
  const build = () => {
    const pool = makePool();
    const app = express();
    mapDbInputErrors(app, pool);
    const route = (path, sql, status = 500) => app.get(path, async (req, res) => {
      try { await pool.query(sql); res.json({ ok: true }); } catch { res.status(status).json({ success: false, error: 'Failed to load' }); }
    });
    route('/uuid', 'BAD_UUID'); route('/dup', 'DUP'); route('/bug', 'BUG'); route('/down', 'DOWN'); route('/fine', 'SELECT 1');
    route('/handled', 'BAD_UUID', 404);
    app.get('/client', async (req, res) => {
      const client = await pool.connect();
      try { await client.query('TOO_LONG'); res.json({ ok: true }); } catch { res.status(500).json({ success: false, error: 'Failed to save' }); } finally { client.release(); }
    });
    app.get('/retry', async (req, res) => {
      try { await pool.query('DUP'); } catch { /* retried with another value */ }
      res.json({ ok: true });
    });
    return app;
  };

  it('turns a 500 caused by the caller\'s input into 400 / 409', async () => {
    const app = build();
    const bad = await request(app).get('/uuid');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/wrong format/);
    expect((await request(app).get('/dup')).status).toBe(409);
    expect((await request(app).get('/client')).status).toBe(400);
  });

  it('does not touch real server faults, handled errors or successes', async () => {
    const app = build();
    expect((await request(app).get('/bug')).status).toBe(500); // unknown column: a bug in our SQL, not mapped here
    expect((await request(app).get('/down')).status).toBe(500);
    expect((await request(app).get('/handled')).status).toBe(404);
    expect((await request(app).get('/fine')).status).toBe(200);
    expect((await request(app).get('/retry')).status).toBe(200);
  });

  it('watchPool is idempotent', () => {
    const pool = makePool();
    watchPool(pool); const patched = pool.query; watchPool(pool);
    expect(pool.query).toBe(patched);
  });
});

describe('limits', () => {
  it('exposes the lengths the front end limits sit under', () => {
    expect(LIMITS.title).toBe(500);
    expect(LIMITS.name).toBeGreaterThanOrEqual(255);
    expect(LIMITS.long).toBeGreaterThanOrEqual(10000);
  });
});
