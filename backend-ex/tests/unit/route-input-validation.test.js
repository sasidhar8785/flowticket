/**
 * Input rules of the write routes fixed in the validation pass: ticket create / update / bulk, knowledge base,
 * CMDB assets and business services, dashboards and custom reports, SLA policies. Each group is tested through its
 * schema with hostile and sloppy input; the live behaviour (400 bodies through the gateway) was checked with real requests.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import { validate, ValidationError } from '../../shared/validate.js';
import { createTicketSchema, updateTicketSchema, ticketIdList } from '../../microservices/ticket-service/lib/input.js';
import { articleSchema, categorySchema } from '../../microservices/knowledge-base-service/input.js';
import { assetSchema, businessServiceSchema } from '../../microservices/cmdb-service/input.js';
import { dashboardSchema, customReportSchema } from '../../microservices/reports-service/input.js';

const require = createRequire(import.meta.url);

const reject = (body, schema, field) => {
  let caught;
  try { validate(body, schema); } catch (e) { caught = e; }
  // by name: the CommonJS SLA service loads validate.js through require(), a second module instance of the same class
  expect(caught?.name, JSON.stringify(body).slice(0, 80)).toBe('ValidationError');
  if (field) expect(caught.field).toBe(field);
  return caught;
};
const HOSTILE_STRINGS = [12345, ['a'], { a: 1 }, true, 'x'.repeat(100001), 'a\u0000b'];

describe('tickets', () => {
  const good = { title: 'Printer is down', description: 'It says offline', category: 'Hardware' };

  it('accepts a normal ticket and defaults nothing it was not given', () => {
    expect(validate(good, createTicketSchema)).toEqual(good);
    expect(validate({ ...good, priority: 'high', assignee_id: null, auto_assign: false }, createTicketSchema)).toMatchObject({ priority: 'high', assignee_id: null, auto_assign: false });
  });

  it('rejects wrong types, huge values and null bytes in title, description and category', () => {
    for (const bad of HOSTILE_STRINGS) {
      for (const field of ['title', 'description', 'category']) reject({ ...good, [field]: bad }, createTicketSchema, field);
    }
    reject({ ...good, title: 'x'.repeat(501) }, createTicketSchema, 'title');
    reject({ ...good, category: 'x'.repeat(101) }, createTicketSchema, 'category');
    reject({ ...good, title: '   ' }, createTicketSchema, 'title');
  });

  it('rejects unknown priority / assignee shape; ignores fields a client must not set', () => {
    reject({ ...good, priority: 'urgentx' }, createTicketSchema, 'priority');
    reject({ ...good, priority: 5 }, createTicketSchema, 'priority');
    reject({ ...good, assignee_id: 'not-a-uuid' }, createTicketSchema, 'assignee_id');
    reject({ ...good, assignee_id: { a: 1 } }, createTicketSchema, 'assignee_id');
    const out = validate({ ...good, status: 'closed', created_by: 'x', tenant_id: 'y', id: 'TICK-1', is_admin: true, assigned_to: 'z' }, createTicketSchema);
    expect(Object.keys(out).sort()).toEqual(['category', 'description', 'title']);
  });

  it('update: every field optional, same checks when present, null title is refused', () => {
    expect(validate({}, updateTicketSchema)).toEqual({});
    expect(validate({ status: 'resolved', customer_tier: 'basic', assignee_id: '' }, updateTicketSchema)).toEqual({ status: 'resolved', customer_tier: 'basic', assignee_id: null });
    reject({ status: 'zzz' }, updateTicketSchema, 'status');
    reject({ customer_tier: 'gold' }, updateTicketSchema, 'customer_tier');
    reject({ title: '' }, updateTicketSchema, 'title');
    reject({ title: ['x'] }, updateTicketSchema, 'title');
  });

  it('bulk ticketIds: a bounded list of plain ids', () => {
    const rule = ticketIdList();
    expect(rule(['TICK-1', 'TICK-2', 'TICK-1'], 'ticketIds')).toEqual(['TICK-1', 'TICK-2']);
    for (const bad of ['TICK-1', [], [{ a: 1 }], ['a\u0000'], ['has space'], ['../x'], Array.from({ length: 501 }, (_, i) => `TICK-${i}`)]) {
      expect(() => rule(bad, 'ticketIds'), JSON.stringify(bad).slice(0, 40)).toThrow(ValidationError);
    }
  });
});

describe('knowledge base', () => {
  const article = { title: 'Reset a password', content: '<p>Steps</p>' };

  it('articles: required title + content, bounded, status and tags checked', () => {
    expect(validate({ ...article, status: 'draft', tags: ['a', 'b'], category_id: null }, articleSchema(false))).toMatchObject({ status: 'draft', tags: ['a', 'b'], category_id: null });
    for (const bad of HOSTILE_STRINGS.slice(0, 4)) { reject({ ...article, title: bad }, articleSchema(false), 'title'); reject({ ...article, content: bad }, articleSchema(false), 'content'); }
    reject({ title: 'x' }, articleSchema(false), 'content');
    reject({ ...article, content: 'x'.repeat(200001) }, articleSchema(false), 'content');
    reject({ ...article, status: 'zzz' }, articleSchema(false), 'status');
    reject({ ...article, tags: 'abc' }, articleSchema(false), 'tags');
    reject({ ...article, tags: [{ a: 1 }] }, articleSchema(false));
    reject({ ...article, category_id: 'nope' }, articleSchema(false), 'category_id');
  });

  it('articles: mass-assigned fields are dropped, partial updates allowed', () => {
    expect(Object.keys(validate({ ...article, author_id: 'x', tenant_id: 'y', view_count: 99999, id: 'z' }, articleSchema(false))).sort()).toEqual(['content', 'title']);
    expect(validate({ summary: 's' }, articleSchema(true))).toEqual({ summary: 's' });
  });

  it('categories: name, colour (#rrggbb) and sort order', () => {
    expect(validate({ name: 'How-to', color: '#336699', sort_order: 2 }, categorySchema)).toMatchObject({ name: 'How-to', color: '#336699', sort_order: 2 });
    reject({ name: ['x'] }, categorySchema, 'name');
    reject({ name: 'x', color: 'red' }, categorySchema, 'color');
    reject({ name: 'x', sort_order: 1e12 }, categorySchema, 'sort_order');
    reject({ name: 'x', parent_id: 'abc' }, categorySchema, 'parent_id');
  });
});

describe('CMDB', () => {
  const asset = { name: 'web-01', category: 'Hardware' };

  it('assets: strings are strings, lengths follow the columns, criticality is one of four', () => {
    expect(validate({ ...asset, criticality: 'high', tags: ['prod'], attributes: { os: 'linux' } }, assetSchema(false))).toMatchObject({ criticality: 'high', tags: ['prod'] });
    for (const bad of HOSTILE_STRINGS) reject({ ...asset, name: bad }, assetSchema(false), 'name');
    for (const field of ['category', 'environment', 'status', 'location', 'department', 'cloud_region']) reject({ ...asset, [field]: ['x'] }, assetSchema(false), field);
    reject({ ...asset, category: 'x'.repeat(51) }, assetSchema(false), 'category');
    reject({ ...asset, criticality: 'zzz' }, assetSchema(false), 'criticality');
    reject({ ...asset, owner_user_id: 'x' }, assetSchema(false), 'owner_user_id');
    reject({ ...asset, attributes: 'x' }, assetSchema(false), 'attributes');
    reject({ ...asset, labels: [] }, assetSchema(false), 'labels');
    reject({ category: 'Hardware' }, assetSchema(false), 'name');
  });

  it('assets: tags may be a list (UI) or an object (older imports); mass assignment dropped', () => {
    expect(validate({ ...asset, tags: { a: 1 } }, assetSchema(false)).tags).toEqual({ a: 1 });
    reject({ ...asset, tags: 'x' }, assetSchema(false));
    const out = validate({ ...asset, tenant_id: 'x', id: 'y', created_by: 'z' }, assetSchema(false));
    expect(Object.keys(out).sort()).toEqual(['category', 'name']);
  });

  it('business services: name, text fields and the SLA target (clearable)', () => {
    expect(validate({ name: 'Payroll', sla_target: '99.9' }, businessServiceSchema(false)).sla_target).toBe(99.9);
    expect(validate({ sla_target: null }, businessServiceSchema(true)).sla_target).toBeNull();
    reject({ name: 12345 }, businessServiceSchema(false), 'name');
    reject({ name: 'x'.repeat(201) }, businessServiceSchema(false), 'name');
    reject({ name: 'x', sla_target: 150 }, businessServiceSchema(false), 'sla_target');
    reject({ name: 'x', cost_center: ['a'] }, businessServiceSchema(false), 'cost_center');
  });
});

describe('dashboards and custom reports', () => {
  it('dashboards: name, layout, refresh interval, panels and tags are checked', () => {
    expect(validate({ name: 'Ops', panels: [{ id: 'p1' }], layout: 'grid', refresh_interval: 30, tags: ['a'] }, dashboardSchema(false))).toMatchObject({ name: 'Ops', layout: 'grid' });
    reject({ name: ['x'] }, dashboardSchema(false), 'name');
    reject({ name: 'x', layout: 'spiral' }, dashboardSchema(false), 'layout');
    reject({ name: 'x', refresh_interval: -1 }, dashboardSchema(false), 'refresh_interval');
    reject({ name: 'x', panels: 'abc' }, dashboardSchema(false), 'panels');
    reject({ name: 'x', panels: Array.from({ length: 101 }, () => ({})) }, dashboardSchema(false), 'panels');
    reject({ name: 'x', tags: [1] }, dashboardSchema(false));
    expect(validate({ description: 'd' }, dashboardSchema(true))).toEqual({ description: 'd' });
  });

  it('custom reports: report name, lists, sort order, limit and filters', () => {
    const base = { reportName: 'Open tickets', columns: ['id', 'title'], limit: 50 };
    expect(validate({ ...base, sortBy: 'created_at', sortOrder: 'ASC', filters: { status: ['open'], startDate: '2026-01-01' } }, customReportSchema)).toMatchObject({ sortOrder: 'ASC' });
    reject({ ...base, reportName: ['x'] }, customReportSchema, 'reportName');
    reject({ ...base, columns: 'id' }, customReportSchema, 'columns');
    reject({ ...base, columns: [{ a: 1 }] }, customReportSchema);
    reject({ ...base, groupBy: ['x'] }, customReportSchema, 'groupBy');
    reject({ ...base, sortOrder: 'ASC; select 1' }, customReportSchema, 'sortOrder');
    reject({ ...base, limit: -1 }, customReportSchema, 'limit');
    reject({ ...base, limit: '99999999999999999999' }, customReportSchema, 'limit');
    reject({ ...base, filters: 'abc' }, customReportSchema, 'filters');
    reject({ ...base, filters: { status: 'open' } }, customReportSchema);
    reject({ ...base, filters: { startDate: 'garbage' } }, customReportSchema);
    reject({ ...base, aggregations: 'x' }, customReportSchema, 'aggregations');
  });
});

describe('SLA policies', () => {
  it('uses the shared rules for minutes, priority, hours, days and time zone', () => {
    const { policySchema } = require('../../microservices/sla-service/server.cjs');
    const good = { name: 'Gold', priority: 'high', first_response_time: 60, resolution_time: 480, business_hours_start: '09:00', business_days: ['Monday', 'friday'], timezone: 'Europe/Berlin' };
    expect(validate(good, policySchema(false))).toMatchObject({ business_hours_start: '09:00:00', business_days: ['monday', 'friday'] });
    reject({ ...good, name: ['x'] }, policySchema(false), 'name');
    reject({ ...good, first_response_time: 1e308 }, policySchema(false), 'first_response_time');
    reject({ ...good, first_response_time: -5 }, policySchema(false), 'first_response_time');
    reject({ ...good, resolution_time: 'soon' }, policySchema(false), 'resolution_time');
    reject({ ...good, priority: 'zzz' }, policySchema(false), 'priority');
    reject({ ...good, timezone: 'Mars/Base' }, policySchema(false), 'timezone');
    reject({ ...good, business_days: ['someday'] }, policySchema(false));
    reject({ ...good, business_hours_only: 'sometimes' }, policySchema(false), 'business_hours_only');
    expect(validate({ escalation_assignee_id: '' }, policySchema(true)).escalation_assignee_id).toBeNull();
    expect(Object.keys(validate({ ...good, tenant_id: 'x', created_by: 'y' }, policySchema(false)))).not.toContain('tenant_id');
  });
});
