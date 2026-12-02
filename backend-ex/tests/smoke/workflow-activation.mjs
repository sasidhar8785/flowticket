#!/usr/bin/env node
/**
 * Live check that workflows start and stop following a workflow's status without restarting the workflow service:
 * activate -> the next ticket runs it, deactivate -> it does not, re-activate, edit (new tag), delete -> it does not.
 *
 *   SMOKE_ADMIN_EMAIL=... SMOKE_ADMIN_PASSWORD=... npm run smoke:workflow-activation     (a RUNNING stack, tenant admin)
 *
 * The workflow it creates (name "smoke-activation-<id>") and its tickets are removed again. Exit code 0 = all steps passed.
 */
const BASE = (process.env.SMOKE_BASE_URL || 'http://localhost:3080').replace(/\/+$/, '');
const EMAIL = process.env.SMOKE_ADMIN_EMAIL || 'admin@demo.flowticket.local';
const PASSWORD = process.env.SMOKE_ADMIN_PASSWORD || process.env.SEED_ADMIN_PASSWORD;
if (!PASSWORD) { console.error('Set SMOKE_ADMIN_PASSWORD (or SEED_ADMIN_PASSWORD).'); process.exit(2); }

const run = Math.random().toString(36).slice(2, 8);
const tag = `smoke-${run}`;
let token; let tenantId; let failures = 0;
const call = async (method, path, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`); if (!ok) failures++; };
const definition = (label) => ({
  triggerType: 'ticket_created',
  nodes: [
    { id: 'trigger-1', type: 'trigger', position: { x: 100, y: 100 }, data: { label: 'Ticket created', config: { triggerType: 'ticket_created' } } },
    { id: 'action-1', type: 'action', position: { x: 100, y: 200 }, data: { label: 'Tag', config: { actionType: 'add_tags', config: { tags: label } } } }
  ],
  edges: [{ id: 'e1', source: 'trigger-1', target: 'action-1' }], version: '1.0.0'
});
const tickets = [];
const probe = async (name, expectTag) => {
  const created = await call('POST', '/api/tickets', { title: `smoke ${run} ${name}`, description: 'workflow activation probe', category: 'General', priority: 'low' });
  const id = created.body?.data?.id;
  if (!id) return check(name, false, `ticket not created (${created.status})`);
  tickets.push(id);
  let tags = [];
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 500));
    tags = (await call('GET', `/api/tickets/${id}`)).body?.data?.tags || [];
    if (expectTag ? tags.includes(expectTag) : false) break;
  }
  const hasTag = (t) => tags.includes(t);
  check(name, expectTag ? hasTag(expectTag) : !hasTag(`${tag}-a`) && !hasTag(`${tag}-b`), `tags: ${tags.join(',')}`);
};

const login = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PASSWORD }) }).then((r) => r.json());
token = login?.data?.accessToken; tenantId = login?.data?.user?.tenantId;
if (!token) { console.error('Login failed'); process.exit(2); }

const created = await call('POST', '/api/workflows', { name: `smoke-activation-${run}`, description: 'temporary', status: 'draft', definition: definition(`${tag}-a`) });
const wid = created.body?.data?.id;
if (!wid) { console.error('Could not create the workflow', created.status, created.body); process.exit(2); }
try {
  await probe('draft workflow does not run');
  await call('PUT', `/api/workflows/${wid}`, { status: 'active' });
  await probe('runs right after activation', `${tag}-a`);
  await call('PUT', `/api/workflows/${wid}`, { status: 'draft' });
  await probe('does not run after deactivation');
  await call('PUT', `/api/workflows/${wid}`, { status: 'active' });
  await probe('runs after re-activation', `${tag}-a`);
  await call('PUT', `/api/workflows/${wid}`, { definition: definition(`${tag}-b`) });
  await probe('runs the edited steps', `${tag}-b`);
  await call('DELETE', `/api/workflows/${wid}`);
  await probe('does not run after delete');
} finally {
  await call('DELETE', `/api/workflows/${wid}`).catch(() => {});
  for (const id of tickets) await call('DELETE', `/api/tickets/${id}`).catch(() => {});
}
process.exit(failures ? 1 : 0);
