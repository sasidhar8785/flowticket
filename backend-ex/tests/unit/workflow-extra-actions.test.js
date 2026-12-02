import { describe, it, expect, vi } from 'vitest';
import { createActionRunner, ActionError, UNSUPPORTED_ACTIONS, ACTION_ALIASES } from '../../microservices/workflow-service/workflowActions.js';
import { parseLabels, channelSlug, markdownToStorageHtml } from '../../microservices/workflow-service/workflowActionsExtra.js';
import { createServicesGateway, ServiceCallError } from '../../microservices/workflow-service/workflowServices.js';
import { verifyCsatToken } from '../../shared/csat.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const OWNER = '20000000-0000-0000-0000-000000000009';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-jwt-secret-that-is-long-enough-1234567890';

/** Scripted stand-in for pg, matched on the normalised SQL. */
function fakeDb(state) {
  const run = async (sqlRaw, p = []) => {
    const sql = sqlRaw.replace(/\s+/g, ' ').trim();
    state.sql.push(sql);
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return { rows: [], rowCount: 0 };
    if (/^SELECT id, status, priority, assigned_to, category, due_date, tags, team_id FROM tickets .* FOR UPDATE$/.test(sql)) return { rows: [{ ...state.ticketRow }], rowCount: 1 };
    if (/^UPDATE tickets SET/.test(sql)) {
      const m = /^UPDATE tickets SET (.+), updated_at = NOW\(\) WHERE id = \$(\d+) AND tenant_id = \$(\d+)/.exec(sql);
      for (const part of m[1].split(', ')) { const [col, ph] = part.split(' = '); state.ticketRow[col] = p[Number(ph.slice(1)) - 1]; }
      state.updates.push({ ...state.ticketRow });
      return { rows: [{ ...state.ticketRow }], rowCount: 1 };
    }
    if (/^INSERT INTO ticket_activities/.test(sql)) { state.activities.push({ action: p[3], details: JSON.parse(p[4]) }); return { rows: [], rowCount: 1 }; }
    if (/^INSERT INTO comments/.test(sql)) { state.comments.push({ ticket: p[0], content: p[3], internal: p[4] }); return { rows: [{ id: `c${state.comments.length}`, created_at: new Date() }], rowCount: 1 }; }
    if (/FROM comments c LEFT JOIN users/.test(sql)) return { rows: state.commentRows || [], rowCount: 0 };
    if (/FROM ticket_activities a JOIN tickets/.test(sql)) return { rows: state.activityRows || [], rowCount: 0 };
    if (/^SELECT 1 FROM ticket_csat/.test(sql)) return { rows: state.csatAnswered ? [{ '?column?': 1 }] : [], rowCount: state.csatAnswered ? 1 : 0 };
    if (/^SELECT requester_email, requester_name, created_by FROM tickets/.test(sql)) return { rows: [{ requester_email: state.requesterEmail ?? null, requester_name: 'Cora Customer', created_by: null }], rowCount: 1 };
    if (/^SELECT assigned_to, created_by FROM tickets/.test(sql)) return { rows: [{ assigned_to: null, created_by: null }], rowCount: 1 };
    if (/^INSERT INTO kb_articles/.test(sql)) { state.kb.push({ tenant: p[0], title: p[1], content: p[2], summary: p[3], author: p[4], authorName: p[5], tags: p[6], metadata: JSON.parse(p[7]) }); return { rows: [{ id: 'kb-1' }], rowCount: 1 }; }
    if (/FROM users u JOIN tenant_memberships m/.test(sql)) return { rows: (state.users || []).filter((u) => u.id === p[1] || u.email === p[1]), rowCount: 1 };
    if (/FROM configuration_items WHERE tenant_id/.test(sql)) return { rows: (state.cis || []).filter((c) => c.id === p[1] || c.name.toLowerCase() === String(p[1]).toLowerCase()), rowCount: 1 };
    throw new Error(`unscripted SQL: ${sql}`);
  };
  return { query: run, connect: async () => ({ query: run, release() {} }) };
}

function setup(over = {}) {
  const state = { sql: [], comments: [], activities: [], updates: [], kb: [], ticketRow: { id: 'TKT-1', status: 'open', priority: 'medium', assigned_to: null, category: null, due_date: null, tags: [], team_id: null }, requesterEmail: 'cust@example.com', users: [], cis: [] };
  const services = {
    aiClassify: vi.fn().mockResolvedValue({ category: 'Network', confidence: 0.82, priority: 'high', tags: ['vpn'], alternatives: ['Access'], mode: 'rule-based' }),
    aiSuggest: vi.fn().mockResolvedValue({ type: 'reply', text: 'Hi, we are on it.', items: ['Hi, we are on it.', 'Second'], mode: 'rule-based' }),
    recordMetric: vi.fn().mockResolvedValue({ id: 'm1' }),
    cmdbUpdate: vi.fn().mockResolvedValue({ id: 'ci-1', name: 'srv-web-01', oldValue: 'active', newValue: 'maintenance', changed: true }),
    slackCreateChannel: vi.fn().mockResolvedValue({ ok: true, channel: { id: 'C0123456789', name: 'ticket-tkt-1' } }),
    slackInvite: vi.fn().mockResolvedValue({ ok: true }),
    slackArchiveChannel: vi.fn().mockResolvedValue({ ok: true }),
    slackHistory: vi.fn().mockResolvedValue({ channel: 'C0123456789', messages: [{ user: 'U1', text: 'restarting the router', ts: '1767225600.000100' }] }),
    teamsSend: vi.fn().mockResolvedValue({}),
    docsStore: vi.fn().mockResolvedValue({ id: 'doc-1', url: '/api/docs/tenant-documents/doc-1' }),
    confluenceCreatePage: vi.fn().mockResolvedValue({ id: '9', _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/KB/pages/9' } }),
    sharepointUpload: vi.fn().mockResolvedValue({ id: 'item-1', name: 'incident-report.md', webUrl: 'https://contoso.sharepoint.com/sites/IT/Shared%20Documents/incident-report.md' }),
    integrationStatus: vi.fn().mockResolvedValue('connected')
  };
  const notifier = { sendEmail: vi.fn().mockResolvedValue({}), sendNotification: vi.fn().mockResolvedValue({}) };
  const db = fakeDb(state);
  const actionRunner = createActionRunner({ db, services, notifier, durable: true, ...over });
  const ticket = { id: 'TKT-1', title: 'VPN keeps dropping', description: 'The VPN connection drops every few minutes', status: 'open', priority: 'medium', category: null, tags: [], requester_email: 'cust@example.com', requester_name: 'Cora Customer' };
  const ctx = (extra = {}) => ({ tenantId: T1, actorUserId: OWNER, workflowId: 'wf-1', executionId: 'ex-1', nodeId: 'n1', ticket: { ...ticket }, vars: {}, ...extra });
  return { state, services, notifier, db, actionRunner, ctx, run: (type, cfg, c) => actionRunner.run(type, cfg, c) };
}

describe('restored actions are registered', () => {
  it('every restored action has an implementation (nothing is parked as unsupported)', () => {
    const s = setup();
    for (const a of ['ai_classify', 'ai_suggest', 'create_document', 'send_survey', 'update_metrics', 'create_channel', 'archive_channel', 'cmdb_update']) {
      expect(ACTION_ALIASES[a], a).toBe(a);
      expect(UNSUPPORTED_ACTIONS[a], a).toBeUndefined();
      expect(typeof s.actionRunner.executors[a], a).toBe('function');
    }
  });
});

describe('ai_classify', () => {
  it('sends the ticket text and the category list to the AI service and reports the result without applying it', async () => {
    const s = setup();
    const c = s.ctx();
    const out = await s.run('ai_classify', { categories: 'Network, Access, Hardware', confidenceThreshold: 70 }, c);
    expect(s.services.aiClassify).toHaveBeenCalledWith({ tenantId: T1, ticket: expect.objectContaining({ title: 'VPN keeps dropping' }), categories: ['Network', 'Access', 'Hardware'] });
    expect(out.data).toMatchObject({ category: 'Network', confidence: 82, applied: false, variable: 'ai_classify' });
    expect(c.vars.ai_classify.category).toBe('Network');
    expect(s.state.updates).toHaveLength(0);
    expect(out.message).toMatch(/auto-apply is off/);
  });

  it('auto-applies category and tags above the threshold, raises but never lowers the priority', async () => {
    const s = setup();
    const out = await s.run('ai_classify', { autoApply: true, confidenceThreshold: 70 }, s.ctx());
    expect(out.data.applied).toBe(true);
    expect(s.state.updates[0]).toMatchObject({ category: 'Network', priority: 'high', tags: ['vpn'] });
    expect(s.state.activities.at(-1).action).toBe('ai_classified');

    const low = setup();
    low.services.aiClassify.mockResolvedValue({ category: 'General', confidence: 0.9, priority: 'low', tags: [], mode: 'ai' });
    const c = low.ctx({ ticket: { ...low.ctx().ticket, priority: 'critical' } });
    low.state.ticketRow.priority = 'critical';
    await low.run('ai_classify', { autoApply: true }, c);
    expect(low.state.updates[0].priority).toBe('critical');
  });

  it('does not apply below the threshold', async () => {
    const s = setup();
    s.services.aiClassify.mockResolvedValue({ category: 'Network', confidence: 0.5, priority: 'medium', tags: [], mode: 'rule-based' });
    const out = await s.run('ai_classify', { autoApply: true, confidenceThreshold: 70 }, s.ctx());
    expect(out.data.applied).toBe(false);
    expect(out.message).toMatch(/below the 70% threshold/);
    expect(s.state.updates).toHaveLength(0);
  });

  it('dry run calls the (read-only) AI service but writes nothing', async () => {
    const s = setup();
    const c = s.ctx({ dryRun: true });
    const out = await s.run('ai_classify', { autoApply: true }, c);
    expect(s.services.aiClassify).toHaveBeenCalled();
    expect(out.data.dryRun).toBe(true);
    expect(s.state.updates).toHaveLength(0);
    expect(c.ticket.category).toBe('Network'); // the simulated ticket shows the would-be state to later nodes
  });

  it('validates the threshold and needs a ticket; service failures fail the node', async () => {
    const s = setup();
    await expect(s.run('ai_classify', { confidenceThreshold: 150 }, s.ctx())).rejects.toThrow(/between 0 and 100/);
    await expect(s.run('ai_classify', {}, s.ctx({ ticket: undefined }))).rejects.toThrow(/needs a ticket/);
    s.services.aiClassify.mockRejectedValue(Object.assign(new ServiceCallError('The AI service is not reachable (ECONNREFUSED)'), { code: 'SERVICE_UNREACHABLE' }));
    await expect(s.run('ai_classify', {}, s.ctx())).rejects.toMatchObject({ name: 'ActionError', code: 'SERVICE_UNREACHABLE' });
  });
});

describe('ai_suggest', () => {
  it('attaches the suggestion as an internal comment by default', async () => {
    const s = setup();
    const c = s.ctx();
    const out = await s.run('ai_suggest', { suggestionType: 'reply' }, c);
    expect(s.services.aiSuggest).toHaveBeenCalledWith({ tenantId: T1, ticket: expect.objectContaining({ id: 'TKT-1' }), suggestionType: 'reply' });
    expect(s.state.comments).toHaveLength(1);
    expect(s.state.comments[0]).toMatchObject({ internal: true });
    expect(s.state.comments[0].content).toContain('Suggested reply');
    expect(out.data.attached).toBe(true);
    expect(c.vars.ai_suggest.text).toBe('Hi, we are on it.');
  });

  it('can skip the comment, rejects unknown types, and a dry run adds nothing', async () => {
    const s = setup();
    await s.run('ai_suggest', { suggestionType: 'summary', attach: false }, s.ctx());
    expect(s.state.comments).toHaveLength(0);
    await expect(s.run('ai_suggest', { suggestionType: 'poem' }, s.ctx())).rejects.toThrow(/Unknown suggestion type/);
    await s.run('ai_suggest', {}, s.ctx({ dryRun: true }));
    expect(s.state.comments).toHaveLength(0);
  });
});

describe('send_survey', () => {
  it('e-mails the requester a survey with signed CSAT links for this ticket and tenant', async () => {
    const s = setup();
    const out = await s.run('send_survey', { template: 'csat' }, s.ctx());
    expect(s.notifier.sendEmail).toHaveBeenCalledTimes(1);
    const mail = s.notifier.sendEmail.mock.calls[0][0];
    expect(mail).toMatchObject({ tenantId: T1, to: 'cust@example.com' });
    expect(mail.subject).toContain('VPN keeps dropping');
    const tokens = [...mail.html.matchAll(/token=([^&"]+)/g)].map((m) => decodeURIComponent(m[1].replace(/&amp;.*/, '')));
    expect(tokens.length).toBe(3);
    expect(verifyCsatToken(tokens[0])).toMatchObject({ ok: true, ticketId: 'TKT-1', tenantId: T1 });
    expect(mail.html).toMatch(/rating=good/);
    expect(out.data).toMatchObject({ sent: true, template: 'csat', recipient: 'cust@example.com' });
    expect(s.state.activities.at(-1).action).toBe('survey_sent');
  });

  it('uses the NPS / CES wording and an explicit recipient or question', async () => {
    const s = setup();
    await s.run('send_survey', { template: 'nps', recipient: 'boss@example.com', question: 'Would you tell a friend?' }, s.ctx());
    const mail = s.notifier.sendEmail.mock.calls[0][0];
    expect(mail.to).toBe('boss@example.com');
    expect(mail.html).toContain('Would you tell a friend?');
    expect(mail.html).toContain('>Likely<');
  });

  it('with a delay it pauses durably and sends when the wait is resolved', async () => {
    const s = setup();
    const out = await s.run('send_survey', { template: 'csat', delay: '24h' }, s.ctx());
    expect(out.paused).toBe(true);
    expect(out.pause).toMatchObject({ type: 'survey_delay', survey: { template: 'csat', to: { email: 'cust@example.com' } } });
    expect(new Date(out.pause.resumeAt).getTime() - Date.now()).toBeGreaterThan(23 * 3600 * 1000);
    expect(s.notifier.sendEmail).not.toHaveBeenCalled();

    const resolved = await s.actionRunner.resolveWait({ wait_type: 'survey_delay', payload: { survey: out.pause.survey } }, s.ctx());
    expect(resolved).toMatchObject({ success: true, data: { sent: true } });
    expect(s.notifier.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('other wait types still go to the advanced resolver', async () => {
    const s = setup();
    const r = await s.actionRunner.resolveWait({ wait_type: 'delay', resume_at: new Date(), payload: {} }, s.ctx());
    expect(r.message).toBe('Wait finished');
  });

  it('skips a ticket that already has an answer, refuses a delay without the scheduler, and validates input', async () => {
    const s = setup();
    s.state.csatAnswered = true;
    const out = await s.run('send_survey', {}, s.ctx());
    expect(out.data).toMatchObject({ sent: false, reason: 'already_answered' });
    expect(s.notifier.sendEmail).not.toHaveBeenCalled();

    const nd = setup({ durable: false });
    await expect(nd.run('send_survey', { delay: '1h' }, nd.ctx())).rejects.toThrow(/durable scheduler/);
    await expect(s.run('send_survey', { template: 'quiz' }, s.ctx())).rejects.toThrow(/Unknown survey template/);
    await expect(s.run('send_survey', { delay: 'soon' }, s.ctx())).rejects.toThrow(/Invalid delay/);
    const noMail = setup();
    noMail.state.requesterEmail = null;
    await expect(noMail.run('send_survey', {}, noMail.ctx({ ticket: { ...noMail.ctx().ticket, requester_email: null } }))).rejects.toThrow(/no requester e-mail/);
  });

  it('a failing mail service fails the node; a dry run sends nothing', async () => {
    const s = setup();
    s.notifier.sendEmail.mockRejectedValue(new Error('SMTP down'));
    await expect(s.run('send_survey', {}, s.ctx())).rejects.toThrow(/Survey e-mail not delivered: SMTP down/);
    const d = setup();
    const out = await d.run('send_survey', { delay: '48h' }, d.ctx({ dryRun: true }));
    expect(out.data.dryRun).toBe(true);
    expect(d.notifier.sendEmail).not.toHaveBeenCalled();
  });
});

describe('create_document', () => {
  it('adds a generated incident report to the ticket as an internal comment', async () => {
    const s = setup();
    s.state.activityRows = [{ action: 'status_changed', details: { description: 'Status changed to in progress' }, created_at: new Date('2026-01-01T10:00:00Z') }];
    s.state.commentRows = [{ content: 'Restarted the concentrator', is_internal: true, created_at: new Date('2026-01-01T11:00:00Z'), author: 'Agent Smith' }];
    const c = s.ctx();
    const out = await s.run('create_document', { docType: 'report', storage: 'ticket' }, c);
    const body = s.state.comments[0].content;
    expect(body).toContain('Incident report: VPN keeps dropping');
    expect(body).toContain('Status changed to in progress');
    expect(body).toContain('Restarted the concentrator');
    expect(s.state.comments[0].internal).toBe(true);
    expect(out.data).toMatchObject({ storage: 'ticket', generated: true });
    expect(c.vars.document.title).toBe('Incident report: VPN keeps dropping');
  });

  it('writes a knowledge-base draft (never published) for storage kb', async () => {
    const s = setup();
    const out = await s.run('create_document', { docType: 'postmortem', storage: 'kb', title: 'VPN post-mortem', template: 'Root cause: ISP outage' }, s.ctx());
    expect(s.state.kb).toHaveLength(1);
    expect(s.state.kb[0]).toMatchObject({ tenant: T1, title: 'VPN post-mortem', content: 'Root cause: ISP outage', author: OWNER });
    expect(s.state.kb[0].metadata).toMatchObject({ source: 'workflow', ticketId: 'TKT-1', docType: 'postmortem' });
    expect(s.state.sql.find((q) => q.startsWith('INSERT INTO kb_articles'))).toContain("'draft'");
    expect(out.data.articleId).toBe('kb-1');
  });

  it('stores the document in the documentation service (docs)', async () => {
    const s = setup();
    const c = s.ctx();
    const out = await s.run('create_document', { docType: 'summary', storage: 'docs', title: 'Resolution summary', template: 'Fixed by replacing the cable' }, c);
    expect(s.services.docsStore).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, actorUserId: OWNER, title: 'Resolution summary', content: 'Fixed by replacing the cable', docType: 'summary', ticketId: 'TKT-1', workflowId: 'wf-1' }));
    expect(out.data).toMatchObject({ storage: 'docs', documentId: 'doc-1', url: '/api/docs/tenant-documents/doc-1' });
    expect(c.vars.document.documentId).toBe('doc-1');
    expect(s.state.comments[0].content).toContain('/api/docs/tenant-documents/doc-1');
  });

  it('creates a Confluence page with the document converted to storage HTML and the optional space key', async () => {
    const s = setup();
    const out = await s.run('create_document', { storage: 'confluence', spaceKey: 'KB', title: 'VPN PIR', template: '# Root cause\n- ISP outage\n\nSee **notes** <b>' }, s.ctx());
    const arg = s.services.confluenceCreatePage.mock.calls[0][0];
    expect(arg).toMatchObject({ tenantId: T1, title: 'VPN PIR', spaceKey: 'KB' });
    expect(arg.html).toBe('<h1>Root cause</h1><ul><li>ISP outage</li></ul><p>See <strong>notes</strong> &lt;b&gt;</p>');
    expect(out.data).toMatchObject({ pageId: '9', url: 'https://acme.atlassian.net/wiki/spaces/KB/pages/9' });
  });

  it('uploads a markdown file to SharePoint (default or given folder)', async () => {
    const s = setup();
    const out = await s.run('create_document', { storage: 'sharepoint', folder: 'Incidents/2026', title: 'Incident report: VPN', template: 'body' }, s.ctx());
    expect(s.services.sharepointUpload).toHaveBeenCalledWith({ tenantId: T1, name: 'incident-report-vpn.md', content: 'body', folder: 'Incidents/2026' });
    expect(out.data.url).toMatch(/sharepoint\.com/);
    expect(s.state.comments[0].content).toContain('SharePoint file saved');
  });

  it('tells the person to connect Confluence / SharePoint first, in a test run and in a real run', async () => {
    const s = setup();
    const notConnected = Object.assign(new ServiceCallError('Confluence is not connected for this workspace: connect Confluence in Settings > Integrations first', { code: 'NOT_CONFIGURED' }));
    s.services.confluenceCreatePage.mockRejectedValue(notConnected);
    await expect(s.run('create_document', { storage: 'confluence' }, s.ctx())).rejects.toThrow(/connect Confluence in Settings > Integrations first/);
    s.services.integrationStatus.mockResolvedValue('not_configured');
    await expect(s.run('create_document', { storage: 'sharepoint' }, s.ctx({ dryRun: true }))).rejects.toThrow(/connect SharePoint in Settings > Integrations first/);
    await expect(s.run('create_document', { storage: 'confluence' }, s.ctx({ dryRun: true }))).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
    s.services.integrationStatus.mockResolvedValue('connected');
    const ok = await s.run('create_document', { storage: 'sharepoint' }, s.ctx({ dryRun: true }));
    expect(ok.data.dryRun).toBe(true);
    expect(s.services.sharepointUpload).not.toHaveBeenCalled();
  });

  it('validates and a dry run writes nothing', async () => {
    const s = setup();
    await expect(s.run('create_document', { storage: 'fax' }, s.ctx())).rejects.toThrow(/Unknown storage/);
    await expect(s.run('create_document', { docType: 'novel' }, s.ctx())).rejects.toThrow(/Unknown document type/);
    for (const storage of ['kb', 'docs', 'ticket']) {
      const out = await s.run('create_document', { storage }, s.ctx({ dryRun: true }));
      expect(out.data.dryRun).toBe(true);
    }
    expect(s.state.kb).toHaveLength(0);
    expect(s.state.comments).toHaveLength(0);
    expect(s.services.docsStore).not.toHaveBeenCalled();
  });

  it('markdownToStorageHtml escapes HTML and handles headings, lists and bold', () => {
    expect(markdownToStorageHtml('')).toBe('<p></p>');
    expect(markdownToStorageHtml('## A & B\n* one\n* two\ntext')).toBe('<h2>A &amp; B</h2><ul><li>one</li><li>two</li></ul><p>text</p>');
  });
});

describe('update_metrics', () => {
  it('records a counter (default 1), a gauge and a timer through the analytics service', async () => {
    const s = setup();
    await s.run('update_metrics', { metricName: 'tickets.escalated', metricType: 'counter', labels: 'team=network, tier=2' }, s.ctx());
    expect(s.services.recordMetric).toHaveBeenLastCalledWith(expect.objectContaining({ tenantId: T1, name: 'tickets.escalated', type: 'counter', value: 1, labels: { team: 'network', tier: '2' }, workflowId: 'wf-1', ticketId: 'TKT-1' }));
    await s.run('update_metrics', { metricName: 'queue_depth', metricType: 'gauge', value: '17' }, s.ctx());
    expect(s.services.recordMetric).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'gauge', value: 17 }));
    await s.run('update_metrics', { metricName: 'time_to_first_reply', metricType: 'timer', value: 42.5 }, s.ctx());
    expect(s.services.recordMetric).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'timer', value: 42.5 }));
  });

  it('validates name, type, value and labels; a dry run records nothing', async () => {
    const s = setup();
    await expect(s.run('update_metrics', { metricName: 'Bad Name' }, s.ctx())).rejects.toThrow(/Metric name/);
    await expect(s.run('update_metrics', { metricName: 'x', metricType: 'histogram' }, s.ctx())).rejects.toThrow(/Unknown metric type/);
    await expect(s.run('update_metrics', { metricName: 'x', metricType: 'gauge' }, s.ctx())).rejects.toThrow(/needs a value/);
    await expect(s.run('update_metrics', { metricName: 'x', value: 'many' }, s.ctx())).rejects.toThrow(/not a number/);
    await expect(s.run('update_metrics', { metricName: 'x', metricType: 'timer', value: -1 }, s.ctx())).rejects.toThrow(/negative/);
    await expect(s.run('update_metrics', { metricName: 'x', labels: 'novalue' }, s.ctx())).rejects.toThrow(/name=value/);
    await s.run('update_metrics', { metricName: 'x' }, s.ctx({ dryRun: true }));
    expect(s.services.recordMetric).not.toHaveBeenCalled();
  });

  it('parseLabels caps at five pairs', () => {
    expect(parseLabels('a=1,b=2,c=3,d=4,e=5')).toEqual({ a: '1', b: '2', c: '3', d: '4', e: '5' });
    expect(() => parseLabels('a=1,b=2,c=3,d=4,e=5,f=6')).toThrow(ActionError);
    expect(parseLabels('')).toEqual({});
  });
});

describe('create_channel / archive_channel', () => {
  it('creates a Slack channel with a sanitised name, invites members by e-mail and notes it on the ticket', async () => {
    const s = setup();
    const c = s.ctx();
    const out = await s.run('create_channel', { channelType: 'slack', namePattern: 'INC: VPN Outage #TKT-1', members: 'ann@example.com, bob@example.com' }, c);
    expect(s.services.slackCreateChannel).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, name: 'inc-vpn-outage-tkt-1', isPrivate: false }));
    expect(s.services.slackInvite).toHaveBeenCalledWith({ tenantId: T1, channel: 'C0123456789', emails: ['ann@example.com', 'bob@example.com'] });
    expect(c.vars.channel).toMatchObject({ type: 'slack', id: 'C0123456789' });
    expect(out.data.invited).toEqual(['ann@example.com', 'bob@example.com']);
    expect(s.state.comments[0].content).toMatch(/Slack channel #ticket-tkt-1 created/);
  });

  it('reports members that could not be invited without failing the channel', async () => {
    const s = setup();
    s.services.slackInvite.mockRejectedValue(new ServiceCallError('users_not_found'));
    const out = await s.run('create_channel', { channelType: 'slack', members: 'ann@example.com' }, s.ctx());
    expect(out.data.notInvited).toEqual([{ member: 'ann@example.com', reason: 'users_not_found' }]);
    expect(out.data.invited).toEqual([]);
  });

  it('opens a real conference room link and e-mails the members; Teams announces the room in the connected channel', async () => {
    const s = setup();
    const out = await s.run('create_channel', { channelType: 'conference', namePattern: 'war room', members: 'ann@example.com' }, s.ctx());
    expect(out.data.url).toMatch(/^https:\/\/meet\.jit\.si\/war-room-[0-9a-f]{8}$/);
    expect(s.notifier.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'ann@example.com' }));
    expect(s.services.slackCreateChannel).not.toHaveBeenCalled();
    const t = await s.run('create_channel', { channelType: 'teams' }, s.ctx());
    expect(s.services.teamsSend).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, actions: [expect.objectContaining({ title: 'Join room' })] }));
    expect(t.data.type).toBe('teams');
  });

  it('validates and a dry run creates nothing', async () => {
    const s = setup();
    await expect(s.run('create_channel', { channelType: 'irc' }, s.ctx())).rejects.toThrow(/Unknown channel type/);
    await expect(s.run('create_channel', { members: 'nobody' }, s.ctx())).rejects.toThrow(/neither an e-mail address nor an active member/);
    await s.run('create_channel', { channelType: 'slack' }, s.ctx({ dryRun: true }));
    expect(s.services.slackCreateChannel).not.toHaveBeenCalled();
  });

  it('archive_channel copies the history to the ticket first, then archives (using the channel created earlier in the run)', async () => {
    const s = setup();
    const order = [];
    s.services.slackHistory.mockImplementation(async () => { order.push('history'); return { messages: [{ user: 'U1', text: 'restarting the router', ts: '1767225600.000100' }] }; });
    s.services.slackArchiveChannel.mockImplementation(async () => { order.push('archive'); return { ok: true }; });
    const c = s.ctx({ vars: { channel: { type: 'slack', id: 'C0123456789' } } });
    const out = await s.run('archive_channel', { channelType: 'slack' }, c);
    expect(order).toEqual(['history', 'archive']);
    expect(s.services.slackArchiveChannel).toHaveBeenCalledWith({ tenantId: T1, channel: 'C0123456789' });
    expect(s.state.comments[0].content).toContain('restarting the router');
    expect(out.data).toMatchObject({ archived: true, exported: 1 });
  });

  it('does not archive when the history cannot be exported, unless exporting is off', async () => {
    const s = setup();
    s.services.slackHistory.mockRejectedValue(new ServiceCallError('Slack API error: missing_scope'));
    await expect(s.run('archive_channel', { channelId: 'C0123456789' }, s.ctx())).rejects.toThrow(/missing_scope/);
    expect(s.services.slackArchiveChannel).not.toHaveBeenCalled();
    await s.run('archive_channel', { channelId: 'C0123456789', exportHistory: false }, s.ctx());
    expect(s.services.slackArchiveChannel).toHaveBeenCalledTimes(1);
  });

  it('needs a channel; conference rooms are only marked closed', async () => {
    const s = setup();
    await expect(s.run('archive_channel', {}, s.ctx())).rejects.toThrow(/No channel to archive/);
    const out = await s.run('archive_channel', { channelType: 'conference', channelId: 'https://meet.jit.si/x-1' }, s.ctx());
    expect(out.data.archived).toBe(false);
    expect(s.services.slackArchiveChannel).not.toHaveBeenCalled();
  });

  it('channelSlug follows Slack naming rules', () => {
    expect(channelSlug('#My Channel!! 2026')).toBe('my-channel-2026');
    expect(channelSlug('', 'fallback')).toBe('fallback');
    expect(channelSlug('a'.repeat(120)).length).toBe(80);
  });
});

describe('cmdb_update', () => {
  it('updates the configuration item through the CMDB service and notes it on the ticket', async () => {
    const s = setup();
    const out = await s.run('cmdb_update', { itemType: 'server', itemId: 'srv-web-01', field: 'status', value: 'maintenance' }, s.ctx());
    expect(s.services.cmdbUpdate).toHaveBeenCalledWith(expect.objectContaining({ tenantId: T1, actorUserId: OWNER, item: 'srv-web-01', itemType: 'server', field: 'status', value: 'maintenance', context: expect.objectContaining({ workflowId: 'wf-1', ticketId: 'TKT-1' }) }));
    expect(out.message).toMatch(/Updated status of "srv-web-01"/);
    expect(s.state.activities.at(-1).action).toBe('ci_updated');
  });

  it('validates, maps a missing item to a clear error, and a dry run only looks the item up', async () => {
    const s = setup();
    await expect(s.run('cmdb_update', { field: 'status', value: 'x' }, s.ctx())).rejects.toThrow(/No configuration item/);
    await expect(s.run('cmdb_update', { itemId: 'a', field: 'colour', value: 'x' }, s.ctx())).rejects.toThrow(/Unknown field/);
    await expect(s.run('cmdb_update', { itemId: 'a', field: 'status' }, s.ctx())).rejects.toThrow(/No new value/);
    s.services.cmdbUpdate.mockRejectedValue(new ServiceCallError('Configuration item "ghost" does not exist in this tenant (matched by id or exact name)'));
    await expect(s.run('cmdb_update', { itemId: 'ghost', field: 'notes', value: 'x' }, s.ctx())).rejects.toMatchObject({ code: 'CI_NOT_FOUND' });

    const d = setup();
    d.state.cis = [{ id: 'ci-1', name: 'srv-web-01', type: 'server', status: 'active' }];
    const out = await d.run('cmdb_update', { itemId: 'SRV-WEB-01', field: 'owner', value: 'ops' }, d.ctx({ dryRun: true }));
    expect(out.data).toMatchObject({ dryRun: true, ci: 'srv-web-01' });
    expect(d.services.cmdbUpdate).not.toHaveBeenCalled();
    await expect(d.run('cmdb_update', { itemId: 'nope', field: 'owner', value: 'ops' }, d.ctx({ dryRun: true }))).rejects.toMatchObject({ code: 'CI_NOT_FOUND' });
  });
});

describe('services gateway', () => {
  const env = { SERVICE_KEY: 'k'.repeat(40) };
  const urlOf = (key) => `http://${key}.test`;
  const reply = (status, body) => vi.fn().mockResolvedValue({ status, ok: status >= 200 && status < 300, json: async () => body });

  it('sends the service key and the tenant, and unwraps data', async () => {
    const fetchImpl = reply(200, { success: true, data: { category: 'Network' } });
    const g = createServicesGateway({ env, fetchImpl, urlOf });
    const out = await g.aiClassify({ tenantId: T1, ticket: { title: 't' }, categories: ['a'] });
    expect(out).toEqual({ category: 'Network' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://ai-enhanced.test/internal/classify');
    expect(init.headers).toMatchObject({ 'X-Service-Key': env.SERVICE_KEY, 'X-Tenant-Id': T1 });
  });

  it('talks to integration-engine for Slack with the operation name', async () => {
    const fetchImpl = reply(200, { success: true, data: { ok: true } });
    const g = createServicesGateway({ env, fetchImpl, urlOf });
    await g.slackArchiveChannel({ tenantId: T1, channel: 'C1' });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://integration.test/api/v2/integrations/slack/execute');
    expect(JSON.parse(init.body)).toEqual({ operation: 'archiveChannel', data: { channel: 'C1' } });
  });

  it('reaches docs-engine, Confluence, SharePoint and the integration status list', async () => {
    const fetchImpl = reply(200, { success: true, data: { id: 'x' } });
    const g = createServicesGateway({ env, fetchImpl, urlOf });
    await g.docsStore({ tenantId: T1, title: 't', content: 'c', docType: 'report' });
    expect(fetchImpl.mock.calls[0][0]).toBe('http://docs.test/internal/documents');
    await g.confluenceCreatePage({ tenantId: T1, title: 't', html: '<p>x</p>', spaceKey: 'KB' });
    expect(fetchImpl.mock.calls[1][0]).toBe('http://integration.test/api/v2/integrations/confluence/execute');
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ operation: 'createPage', data: { title: 't', html: '<p>x</p>', spaceKey: 'KB' } });
    await g.sharepointUpload({ tenantId: T1, name: 'a.md', content: 'c' });
    expect(JSON.parse(fetchImpl.mock.calls[2][1].body)).toEqual({ operation: 'uploadFile', data: { name: 'a.md', content: 'c' } });

    const list = createServicesGateway({ env, urlOf, fetchImpl: reply(200, { success: true, data: [{ id: 'confluence', status: 'connected' }, { id: 'sharepoint', status: 'not_configured' }] }) });
    expect(await list.integrationStatus({ tenantId: T1, name: 'confluence' })).toBe('connected');
    expect(await list.integrationStatus({ tenantId: T1, name: 'sharepoint' })).toBe('not_configured');
    expect(await list.integrationStatus({ tenantId: T1, name: 'nothing' })).toBe('not_configured');
  });

  it('turns failures into readable errors', async () => {
    const g = (fetchImpl, e = env) => createServicesGateway({ env: e, fetchImpl, urlOf });
    await expect(g(vi.fn(), {}).recordMetric({ tenantId: T1 })).rejects.toThrow(/SERVICE_KEY is not configured/);
    await expect(g(reply(404, { success: false, status: 'not_configured' })).slackHistory({ tenantId: T1, channel: 'C1' })).rejects.toThrow(/connect Slack in Settings > Integrations first/);
    await expect(g(reply(404, { success: false, error: 'Slack channel "x" was not found' })).slackHistory({ tenantId: T1, channel: 'x' })).rejects.toThrow(/was not found/);
    await expect(g(reply(503, { success: false })).cmdbUpdate({ tenantId: T1 })).rejects.toThrow(/not available/);
    await expect(g(reply(500, { success: false, error: 'boom' })).cmdbUpdate({ tenantId: T1 })).rejects.toThrow(/boom/);
    await expect(g(vi.fn().mockRejectedValue(Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }))).aiSuggest({ tenantId: T1, ticket: {}, suggestionType: 'reply' })).rejects.toThrow(/not reachable \(ECONNREFUSED\)/);
    await expect(g(vi.fn().mockRejectedValue(Object.assign(new Error('t'), { name: 'TimeoutError' }))).aiSuggest({ tenantId: T1, ticket: {}, suggestionType: 'reply' })).rejects.toMatchObject({ code: 'SERVICE_TIMEOUT' });
    await expect(g(vi.fn()).recordMetric({})).rejects.toThrow(/no tenant/);
  });
});
