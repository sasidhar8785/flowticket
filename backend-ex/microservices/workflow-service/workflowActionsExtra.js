/**
 * Workflow actions that were offered by the builders and are now implemented for real:
 *
 *   ai_classify      ai-enhanced-service (LLM when a key is configured, rule-based otherwise) -> optional auto-apply
 *   ai_suggest       reply / summary / next steps drafted by the AI service, attached as an internal comment
 *   create_document  incident report / post-mortem / summary / timeline -> ticket comment, KB draft, docs-engine,
 *                    Confluence page or SharePoint file (the last two need that integration connected)
 *   send_survey      CSAT-style survey e-mail with the signed links of shared/csat.js (optionally after a durable delay)
 *   update_metrics   counter / gauge / timer recorded in analytics-service (GET /api/analytics/workflow-metrics)
 *   create_channel   Slack channel (conversations.create + invites), or a conference room link / Teams announcement
 *   archive_channel  copies the Slack history to the ticket, then archives the channel
 *   cmdb_update      status / owner / maintenance window / notes of a configuration item, audited
 *
 * Same contract as workflowActions.js: tenant scoped, an action either does what it says or throws an ActionError
 * (the node fails), dry runs (ctx.dryRun) never write. The two AI actions are read-only on the AI side, so a dry run
 * calls the AI service (with the test ticket's text) to show a real answer but applies nothing.
 * Wired in by createActionRunner(); it receives the shared helpers instead of importing them.
 */

import crypto from 'node:crypto';
import { ActionError, pausedResult, MAX_WAIT_MS } from './workflowErrors.js';
import { parseDurationMs } from './workflowUtils.js';
import { buildCsatLinks, CSAT_RATINGS } from '../../shared/csat.js';

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const METRIC_TYPES = ['counter', 'gauge', 'timer'];
const METRIC_NAME_RE = /^[a-z][a-z0-9_.-]{0,63}$/;
const CHANNEL_TYPES = ['slack', 'teams', 'conference'];
const SUGGESTION_TYPES = ['reply', 'summary', 'next_steps', 'categorize'];
const DOC_TYPES = { report: 'Incident report', postmortem: 'Post-mortem', summary: 'Resolution summary', timeline: 'Timeline' };
const SURVEY_TEMPLATES = ['csat', 'nps', 'ces', 'custom'];
const CI_FIELDS = ['status', 'owner', 'maintenance_window', 'notes'];
const PRIORITY_LADDER = ['low', 'medium', 'high', 'critical'];
const MAX_COMMENT = 10_000;
const MAX_MEMBERS = 20;
export const EXTRA_WAIT_TYPES = ['survey_delay'];

const SURVEY_COPY = {
  csat: { subject: 'How did we do on "{title}"?', question: 'How satisfied are you with how we handled your request?', labels: ['Good', 'Okay', 'Bad'] },
  nps: { subject: 'Would you recommend us? ({title})', question: 'How likely are you to recommend our support to a colleague?', labels: ['Likely', 'Maybe', 'Unlikely'] },
  ces: { subject: 'How easy was it to get help? ({title})', question: 'How easy was it to get your issue resolved?', labels: ['Easy', 'Okay', 'Hard'] },
  custom: { subject: 'A quick question about "{title}"', question: 'How was your experience?', labels: ['Good', 'Okay', 'Bad'] }
};
const SURVEY_COLORS = ['#248a3d', '#8e8e93', '#d70015'];

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clip = (s, n) => { const x = String(s ?? ''); return x.length > n ? `${x.slice(0, n - 1)}...` : x; };
const truthy = (v, dflt = false) => (v === undefined || v === null || v === '' ? dflt : v === true || v === 'true');
const norm = (v) => String(v ?? '').trim().toLowerCase();

/** `k=v, k2=v2` (or an object) -> { k: 'v' } with at most five pairs. */
export function parseLabels(value) {
  if (value === undefined || value === null || value === '') return {};
  let pairs;
  if (typeof value === 'object' && !Array.isArray(value)) pairs = Object.entries(value).map(([k, v]) => [k, String(v)]);
  else {
    pairs = String(value).split(/[,;\n]/).map((s) => s.trim()).filter(Boolean).map((p) => {
      const i = p.indexOf('=');
      if (i <= 0) throw new ActionError(`Label "${p}" must look like name=value`, 'INVALID_CONFIG');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    });
  }
  if (pairs.length > 5) throw new ActionError('At most 5 metric labels', 'INVALID_CONFIG');
  const out = {};
  for (const [k, v] of pairs) {
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,31}$/.test(k)) throw new ActionError(`Label name "${k}" is not valid (letters, digits, "_", ".", "-")`, 'INVALID_CONFIG');
    out[k] = v.slice(0, 100);
  }
  return out;
}

/** Slack channel names: lowercase letters, digits, hyphens, underscores, at most 80 characters. */
export function channelSlug(raw, fallback = 'ticket') {
  const slug = String(raw || '').toLowerCase().replace(/^#/, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/g, '');
  return slug || fallback;
}


/** Markdown-ish text (headings, bullet lists, paragraphs, **bold**) -> Confluence storage-format HTML. */
export function markdownToStorageHtml(md) {
  const inline = (t) => escapeHtml(t).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/_([^_]+)_/g, '<em>$1</em>');
  const out = [];
  let list = false;
  for (const raw of String(md ?? '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (bullet) { if (!list) { out.push('<ul>'); list = true; } out.push(`<li>${inline(bullet[1])}</li>`); continue; }
    if (list) { out.push('</ul>'); list = false; }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  return out.join('') || '<p></p>';
}

const fileSlug = (title) => String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'document';
export const DOCUMENT_STORAGES = ['ticket', 'kb', 'docs', 'confluence', 'sharepoint'];

export function createExtraExecutors(h) {
  const { db, withTx, recordActivity, mutateTicket, tenantOf, pick, splitList, normalizeTags, dry, resolveUserToken, lookupUser, deps, executors } = h;
  const { services, notifier } = deps;

  const needServices = () => {
    if (!services) throw new ActionError('Calls to other services are not configured for the workflow engine', 'NO_SERVICES');
    return services;
  };
  const guard = async (fn) => {
    try { return await fn(); } catch (e) {
      if (e instanceof ActionError) throw e;
      if (e?.name === 'ServiceCallError') throw new ActionError(e.message, e.code || 'SERVICE_CALL_FAILED');
      throw e;
    }
  };
  const setVar = (ctx, name, value) => { ctx.vars = ctx.vars || {}; ctx.vars[name] = value; };
  const varName = (cfg, dflt) => {
    const v = String(pick(cfg, 'targetVariable') ?? dflt).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(v)) throw new ActionError(`Variable name "${v}" is not valid (letters, digits and "_", max 40)`, 'INVALID_CONFIG');
    return v;
  };
  const ticketOf = (ctx) => {
    const t = ctx.ticket;
    if (!t || !t.id) throw new ActionError('This action needs a ticket, but the workflow was started without one (use a ticket trigger)', 'NO_TICKET');
    return t;
  };
  const ticketText = (t) => ({ id: t.id, title: String(t.title || '').slice(0, 500), description: String(t.description || '').slice(0, 5000), category: t.category || null, status: t.status || 'open', priority: t.priority || 'medium', tags: Array.isArray(t.tags) ? t.tags : [] });
  const internalComment = (text, ctx) => executors.add_comment({ comment: clip(text, MAX_COMMENT), commentType: 'internal' }, ctx);

  // ------------------------------------------------------------------ AI

  async function ai_classify(cfg, ctx) {
    const ticket = ticketOf(ctx);
    const target = varName(cfg, 'ai_classify');
    const categories = splitList(pick(cfg, 'categories', 'category')).slice(0, 50);
    let threshold = Number(pick(cfg, 'confidenceThreshold', 'threshold') ?? 70);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) throw new ActionError('Confidence threshold must be between 0 and 100', 'INVALID_CONFIG');
    const autoApply = truthy(pick(cfg, 'autoApply'), false);

    const out = await guard(() => needServices().aiClassify({ tenantId: tenantOf(ctx), ticket: ticketText(ticket), categories }));
    const confidence = Math.round((Number(out.confidence) || 0) * 100);
    const result = { category: out.category || null, confidence, priority: out.priority || null, tags: Array.isArray(out.tags) ? out.tags : [], alternatives: out.alternatives || [], mode: out.mode || 'rule-based', applied: false };
    if (!result.category) throw new ActionError('The AI service could not pick a category for this ticket', 'AI_NO_RESULT');

    const meets = confidence >= threshold;
    if (autoApply && meets) {
      const changes = { category: result.category };
      const current = norm(ticket.priority);
      if (PRIORITY_LADDER.includes(norm(out.priority)) && PRIORITY_LADDER.indexOf(norm(out.priority)) > PRIORITY_LADDER.indexOf(current)) changes.priority = norm(out.priority); // never lowers a priority
      const newTags = normalizeTags(result.tags);
      if (newTags.length > 0) {
        const have = Array.isArray(ticket.tags) ? ticket.tags : [];
        const merged = [...have];
        for (const t of newTags) if (!merged.some((x) => String(x).toLowerCase() === t.toLowerCase())) merged.push(t);
        changes.tags = merged.slice(0, 20);
      }
      await mutateTicket(ctx, changes, 'ai_classified', { confidence, mode: result.mode, threshold });
      result.applied = true;
      result.changes = Object.keys(changes);
    }
    setVar(ctx, target, result);
    const how = result.mode === 'ai' ? 'AI' : 'rule-based';
    return {
      data: { ...result, variable: target, threshold, dryRun: ctx.dryRun === true },
      message: `${ctx.dryRun ? 'Test run: ' : ''}Classified as "${result.category}" (${confidence}% sure, ${how})${autoApply ? (meets ? (ctx.dryRun ? '; would apply it' : '; applied to the ticket') : `; below the ${threshold}% threshold, not applied`) : '; not applied (auto-apply is off)'}`
    };
  }

  async function ai_suggest(cfg, ctx) {
    const ticket = ticketOf(ctx);
    const target = varName(cfg, 'ai_suggest');
    const type = norm(pick(cfg, 'suggestionType', 'type') ?? 'reply').replace(/[\s-]+/g, '_');
    if (!SUGGESTION_TYPES.includes(type)) throw new ActionError(`Unknown suggestion type "${type}" (use ${SUGGESTION_TYPES.join(', ')})`, 'INVALID_CONFIG');
    const attach = truthy(pick(cfg, 'attach', 'attachToTicket'), true);
    const out = await guard(() => needServices().aiSuggest({ tenantId: tenantOf(ctx), ticket: ticketText(ticket), suggestionType: type }));
    const text = String(out.text || '').trim();
    if (!text) throw new ActionError('The AI service returned no suggestion', 'AI_NO_RESULT');
    const result = { type, text, items: Array.isArray(out.items) ? out.items : [], mode: out.mode || 'rule-based', attached: false };
    if (attach) {
      const heading = { reply: 'Suggested reply', summary: 'Ticket summary', next_steps: 'Suggested next steps', categorize: 'Suggested category' }[type];
      await internalComment(`${heading} (${result.mode === 'ai' ? 'AI' : 'rule-based'}):\n${text}`, ctx);
      result.attached = !ctx.dryRun;
    }
    setVar(ctx, target, result);
    return { data: { ...result, variable: target, dryRun: ctx.dryRun === true }, message: `${ctx.dryRun ? 'Test run: ' : ''}${type.replace('_', ' ')} suggestion produced (${result.mode === 'ai' ? 'AI' : 'rule-based'})${attach ? (ctx.dryRun ? '; would be added as an internal comment' : ' and added as an internal comment') : ''}` };
  }

  // ------------------------------------------------------------------ documents

  async function buildDocumentBody(docType, ticket, ctx) {
    const lines = [];
    const created = ticket.created_at ? new Date(ticket.created_at).toISOString() : null;
    lines.push(`# ${DOC_TYPES[docType]}: ${ticket.title || ticket.id}`, '');
    lines.push(`- Ticket: ${ticket.id}`, `- Status: ${ticket.status || 'unknown'}`, `- Priority: ${ticket.priority || 'unspecified'}`);
    if (ticket.category) lines.push(`- Category: ${ticket.category}`);
    if (created) lines.push(`- Opened: ${created}`);
    if (ticket.resolved_at) lines.push(`- Resolved: ${new Date(ticket.resolved_at).toISOString()}`);
    lines.push('');
    if (ticket.description) lines.push('## What happened', '', String(ticket.description).trim(), '');
    let comments = [];
    let activities = [];
    try {
      const c = await db.query(
        `SELECT c.content, c.is_internal, c.created_at, COALESCE(u.name, 'Unknown') AS author
           FROM comments c LEFT JOIN users u ON u.id = c.user_id
          WHERE c.ticket_id = $1 AND c.tenant_id = $2 ORDER BY c.created_at ASC LIMIT 100`, [ticket.id, tenantOf(ctx)]);
      comments = c.rows;
      const a = await db.query(
        `SELECT a.action, a.details, a.created_at FROM ticket_activities a JOIN tickets t ON t.id = a.ticket_id
          WHERE a.ticket_id = $1 AND t.tenant_id = $2 ORDER BY a.created_at ASC LIMIT 100`, [ticket.id, tenantOf(ctx)]);
      activities = a.rows;
    } catch (e) {
      if (e?.code !== '42P01') throw e;
    }
    if (docType === 'timeline' || docType === 'postmortem' || docType === 'report') {
      const events = [
        ...activities.map((a) => ({ at: a.created_at, text: `${String(a.action).replace(/_/g, ' ')}${a.details?.description ? `: ${a.details.description}` : ''}` })),
        ...comments.map((c) => ({ at: c.created_at, text: `${c.is_internal ? 'Internal note' : 'Comment'} by ${c.author}: ${clip(String(c.content).replace(/\s+/g, ' '), 200)}` }))
      ].sort((x, y) => new Date(x.at) - new Date(y.at)).slice(0, 60);
      lines.push('## Timeline', '');
      if (events.length === 0) lines.push('_No recorded events yet._');
      for (const e of events) lines.push(`- ${new Date(e.at).toISOString().replace('T', ' ').slice(0, 16)} UTC: ${e.text}`);
      lines.push('');
    }
    if (ticket.resolution || docType === 'summary' || docType === 'postmortem') {
      lines.push(docType === 'postmortem' ? '## Resolution and follow-up' : '## Resolution', '', ticket.resolution ? String(ticket.resolution).trim() : '_No resolution has been recorded._', '');
    }
    if (docType === 'postmortem') lines.push('## Lessons learned', '', '_To be completed by the team._', '');
    lines.push(`_Generated by workflow on ${new Date().toISOString().slice(0, 10)}._`);
    return lines.join('\n');
  }

  async function create_document(cfg, ctx) {
    const ticket = ticketOf(ctx);
    const docType = norm(pick(cfg, 'docType', 'documentType', 'type') ?? 'report');
    if (!DOC_TYPES[docType]) throw new ActionError(`Unknown document type "${docType}" (use ${Object.keys(DOC_TYPES).join(', ')})`, 'INVALID_CONFIG');
    const storage = norm(pick(cfg, 'storage', 'store', 'destination') ?? 'ticket');
    if (!DOCUMENT_STORAGES.includes(storage)) throw new ActionError(`Unknown storage "${storage}" (use ${DOCUMENT_STORAGES.join(', ')})`, 'INVALID_CONFIG');
    const target = varName(cfg, 'document');
    const title = clip(String(pick(cfg, 'title', 'name') ?? `${DOC_TYPES[docType]}: ${ticket.title || ticket.id}`).trim(), 255);
    const template = String(pick(cfg, 'template', 'body', 'content') ?? '').trim();
    const body = template || await buildDocumentBody(docType, ticket, ctx);
    if (body.length > 200_000) throw new ActionError('The document is too long', 'INVALID_CONFIG');
    const doc = { title, docType, storage, length: body.length, generated: !template };

    const WHERE = { ticket: 'an internal comment', kb: 'a knowledge-base draft', docs: 'a document in the documentation service', confluence: 'a Confluence page', sharepoint: 'a SharePoint file' };
    if (ctx.dryRun) {
      if (storage === 'confluence' || storage === 'sharepoint') {
        const label = storage === 'confluence' ? 'Confluence' : 'SharePoint';
        const status = await guard(() => needServices().integrationStatus({ tenantId: tenantOf(ctx), name: storage }));
        if (status !== 'connected') throw new ActionError(`${label} is not connected for this workspace: connect ${label} in Settings > Integrations first`, 'NOT_CONFIGURED');
      }
      setVar(ctx, target, { ...doc, content: clip(body, 2000) });
      return dry(`would create the document "${title}" (${WHERE[storage]}, ${body.length} characters)`, { ...doc, preview: clip(body, 600) });
    }
    if (storage === 'ticket') {
      await internalComment(`${title}\n\n${body}`, ctx);
      setVar(ctx, target, { ...doc, content: clip(body, 2000) });
      return { data: doc, message: `Document "${title}" added to the ticket as an internal comment${body.length + title.length + 2 > MAX_COMMENT ? ' (shortened to fit)' : ''}` };
    }
    if (storage === 'docs') {
      const stored = await guard(() => needServices().docsStore({ tenantId: tenantOf(ctx), actorUserId: ctx.actorUserId, title, content: body, docType, ticketId: ticket.id, workflowId: ctx.workflowId, executionId: ctx.executionId }));
      setVar(ctx, target, { ...doc, documentId: stored.id, url: stored.url });
      try { await internalComment(`Document saved in the documentation service: "${title}" (${stored.url || stored.id}).`, ctx); } catch { /* the document exists even if the note could not be written */ }
      return { data: { ...doc, documentId: stored.id, url: stored.url }, message: `Document "${title}" saved in the documentation service` };
    }
    if (storage === 'confluence') {
      const spaceKey = String(pick(cfg, 'spaceKey', 'space') ?? '').trim();
      const page = await guard(() => needServices().confluenceCreatePage({ tenantId: tenantOf(ctx), title, html: markdownToStorageHtml(body), spaceKey: spaceKey || undefined }));
      const url = page._links?.webui ? `${page._links.base || ''}${page._links.webui}` : null;
      setVar(ctx, target, { ...doc, pageId: page.id, url });
      try { await internalComment(`Confluence page created: "${title}"${url ? ` (${url})` : ''}.`, ctx); } catch { /* best effort */ }
      return { data: { ...doc, pageId: page.id, url }, message: `Confluence page "${title}" created` };
    }
    if (storage === 'sharepoint') {
      const folder = String(pick(cfg, 'folder') ?? '').trim();
      const file = await guard(() => needServices().sharepointUpload({ tenantId: tenantOf(ctx), name: `${fileSlug(title)}.md`, content: body, folder: folder || undefined }));
      const url = file.webUrl || null;
      setVar(ctx, target, { ...doc, fileId: file.id, url });
      try { await internalComment(`SharePoint file saved: "${file.name || title}"${url ? ` (${url})` : ''}.`, ctx); } catch { /* best effort */ }
      return { data: { ...doc, fileId: file.id, fileName: file.name, url }, message: `SharePoint file "${file.name || title}" saved` };
    }
    // knowledge-base draft (never published automatically: an editor reviews it first)
    const tags = normalizeTags([docType, 'workflow']);
    let article;
    try {
      const authorName = ctx.actorUserId ? ((await lookupUser(ctx, ctx.actorUserId))?.name || null) : null;
      const ins = await db.query(
        `INSERT INTO kb_articles (tenant_id, title, content, summary, author_id, author_name, status, tags, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, $8) RETURNING id`,
        [tenantOf(ctx), title, body, clip(body.replace(/[#*_`>-]+/g, ' ').replace(/\s+/g, ' ').trim(), 300), ctx.actorUserId || null, authorName || 'Workflow', tags,
          JSON.stringify({ source: 'workflow', workflowId: ctx.workflowId, executionId: ctx.executionId, ticketId: ticket.id, docType })]
      );
      article = ins.rows[0];
    } catch (e) {
      if (e?.code === '42P01') throw new ActionError('The knowledge base is not set up for this deployment (kb_articles table is missing)', 'KB_UNAVAILABLE');
      throw e;
    }
    setVar(ctx, target, { ...doc, articleId: article.id });
    try { await internalComment(`Knowledge-base draft created: "${title}" (article ${article.id}, /knowledge-base). It stays a draft until an editor publishes it.`, ctx); } catch { /* the draft exists even if the note could not be written */ }
    return { data: { ...doc, articleId: article.id }, message: `Knowledge-base draft "${title}" created (not published)` };
  }

  // ------------------------------------------------------------------ survey

  async function resolveSurveyRecipient(cfg, ctx) {
    const token = String(pick(cfg, 'recipient', 'to', 'recipients') ?? 'reporter').trim();
    if (EMAIL_RE.test(token)) return { email: token, name: null };
    const key = token.toLowerCase();
    if (['reporter', 'requester', 'creator', 'customer'].includes(key)) {
      let t = ctx.ticket || {};
      if (!t.requester_email && !ctx.dryRun && t.id) {
        const r = await db.query('SELECT requester_email, requester_name, created_by FROM tickets WHERE id = $1 AND tenant_id = $2', [t.id, tenantOf(ctx)]);
        t = { ...t, ...(r.rows[0] || {}) };
      }
      if (t.requester_email && EMAIL_RE.test(t.requester_email)) return { email: t.requester_email, name: t.requester_name || null };
      const user = await resolveUserToken(ctx, 'reporter');
      if (user?.email) return { email: user.email, name: user.name || null };
      throw new ActionError('The ticket has no requester e-mail address to send the survey to (set a recipient address in the action)', 'NO_RECIPIENT');
    }
    const user = await resolveUserToken(ctx, token);
    if (!user?.email) throw new ActionError(`Survey recipient "${token}" is neither an e-mail address nor an active member of this tenant`, 'INVALID_CONFIG');
    return { email: user.email, name: user.name || null };
  }

  function surveyHtml({ template, question, ticket, tenantId, to }) {
    const copy = SURVEY_COPY[template];
    const links = buildCsatLinks({ id: ticket.id, tenant_id: tenantId });
    const buttons = CSAT_RATINGS.map((rating, i) => `<a href="${escapeHtml(links[rating])}" style="display:inline-block;padding:12px 20px;margin:0 6px 8px 0;border-radius:10px;background:${SURVEY_COLORS[i]};color:#ffffff;font-weight:600;text-decoration:none;font-family:-apple-system,Segoe UI,Roboto,sans-serif">${copy.labels[i]}</a>`).join('');
    return [
      '<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;color:#1c1c1e">',
      `<p style="margin:0 0 8px 0">Hello${to.name ? ` ${escapeHtml(String(to.name).split(' ')[0])}` : ''},</p>`,
      `<p style="margin:0 0 4px 0">About your request <strong>${escapeHtml(clip(ticket.title || ticket.id, 120))}</strong>:</p>`,
      `<p style="margin:12px 0">${escapeHtml(question)}</p>`,
      buttons,
      '<p style="margin:16px 0 0 0;font-size:12px;color:#6e6e73">One tap is enough. The link works once and expires after two weeks.</p>',
      '</div>'
    ].join('');
  }

  async function surveyAlreadyAnswered(ctx, ticketId) {
    try {
      const r = await db.query('SELECT 1 FROM ticket_csat WHERE ticket_id = $1 AND tenant_id = $2', [ticketId, tenantOf(ctx)]);
      return r.rows.length > 0;
    } catch (e) {
      if (e?.code === '42P01') return false;
      throw e;
    }
  }

  async function deliverSurvey(ctx, { template, to, subject, question }) {
    if (!notifier?.sendEmail) throw new ActionError('Notification service is not configured', 'NO_NOTIFIER');
    const ticket = ticketOf(ctx);
    if (await surveyAlreadyAnswered(ctx, ticket.id)) return { sent: false, reason: 'already_answered' };
    const html = surveyHtml({ template, question, ticket, tenantId: tenantOf(ctx), to });
    try {
      await notifier.sendEmail({ tenantId: tenantOf(ctx), to: to.email, subject, html });
    } catch (e) {
      throw new ActionError(`Survey e-mail not delivered: ${e.message}`, 'SURVEY_FAILED');
    }
    try {
      await withTx((client) => recordActivity(client, ctx, ticket.id, 'survey_sent', { description: `Sent a ${template.toUpperCase()} survey to ${to.email}`, template, recipient: to.email }));
    } catch { /* the e-mail is out; the audit row is best effort */ }
    return { sent: true };
  }

  async function send_survey(cfg, ctx) {
    const ticket = ticketOf(ctx);
    const template = norm(pick(cfg, 'template', 'surveyType') ?? 'csat');
    if (!SURVEY_TEMPLATES.includes(template)) throw new ActionError(`Unknown survey template "${template}" (use ${SURVEY_TEMPLATES.join(', ')})`, 'INVALID_CONFIG');
    const copy = SURVEY_COPY[template];
    const subject = clip(String(pick(cfg, 'subject') ?? copy.subject).replace('{title}', clip(ticket.title || ticket.id, 80)).trim(), 200);
    const question = clip(String(pick(cfg, 'question') ?? copy.question).trim(), 500);
    const delayRaw = pick(cfg, 'delay', 'delayBefore');
    const delayMs = delayRaw === undefined || String(delayRaw) === '0' ? 0 : parseDurationMs({ value: String(delayRaw), defaultUnit: 'minutes' });
    if (delayMs === null || !(delayMs >= 0)) throw new ActionError(`Invalid delay "${delayRaw}" (use 0, 1h, 24h, 48h or 7d)`, 'INVALID_CONFIG');
    if (delayMs > MAX_WAIT_MS) throw new ActionError('Delays longer than one year are not supported', 'DELAY_TOO_LONG');
    const to = await resolveSurveyRecipient(cfg, ctx);
    const info = { template, recipient: to.email, subject, scale: '3-point (good / okay / bad) on the CSAT page' };

    if (ctx.dryRun) {
      return dry(`would ${delayMs > 0 ? `wait ${clip(String(delayRaw), 10)} and then ` : ''}e-mail a ${template.toUpperCase()} survey to ${to.email}`, { ...info, delayMs });
    }
    if (delayMs > 0) {
      if (!deps.durable) throw new ActionError('A delayed survey needs the durable scheduler, which is not enabled', 'SCHEDULER_UNAVAILABLE');
      if (!ctx.executionId) throw new ActionError('A delayed survey needs a persisted execution', 'INVALID_CONFIG');
      return pausedResult('survey_delay', Date.now() + delayMs, {
        pause: { survey: { template, to, subject, question } },
        data: { ...info, delayMs },
        message: `Survey to ${to.email} is scheduled in ${String(delayRaw)} (execution paused until then)`
      });
    }
    const out = await deliverSurvey(ctx, { template, to, subject, question });
    if (!out.sent) return { data: { ...info, sent: false, reason: out.reason }, message: 'This ticket already has a survey answer; no survey was sent' };
    return { data: { ...info, sent: true }, message: `${template.toUpperCase()} survey e-mailed to ${to.email}` };
  }

  /** Waits created by send_survey: the delay is over, so the survey goes out now (the node result is what the run records). */
  async function resolveWait(wait, ctx) {
    if (wait.wait_type !== 'survey_delay') throw new ActionError(`Unknown wait type "${wait.wait_type}"`, 'INVALID_CONFIG');
    const s = wait.payload?.survey;
    if (!s?.to?.email || !SURVEY_COPY[s.template]) throw new ActionError('The scheduled survey is incomplete', 'INVALID_CONFIG');
    try {
      const out = await deliverSurvey(ctx, s);
      if (!out.sent) return { success: true, data: { sent: false, reason: out.reason }, message: 'This ticket already has a survey answer; no survey was sent' };
      return { success: true, data: { sent: true, recipient: s.to.email, template: s.template }, message: `${s.template.toUpperCase()} survey e-mailed to ${s.to.email}` };
    } catch (e) {
      return { success: false, data: { sent: false }, message: e.message, error: e.message };
    }
  }

  // ------------------------------------------------------------------ metrics

  async function update_metrics(cfg, ctx) {
    const name = String(pick(cfg, 'metricName', 'name') ?? '').trim();
    if (!METRIC_NAME_RE.test(name)) throw new ActionError('Metric name must start with a lowercase letter and use only a-z, 0-9, "_", "." or "-" (max 64 characters)', 'INVALID_CONFIG');
    const type = norm(pick(cfg, 'metricType', 'type') ?? 'counter');
    if (!METRIC_TYPES.includes(type)) throw new ActionError(`Unknown metric type "${type}" (use ${METRIC_TYPES.join(', ')})`, 'INVALID_CONFIG');
    const raw = pick(cfg, 'value');
    let value;
    if (raw === undefined) {
      if (type !== 'counter') throw new ActionError(`A ${type} needs a value`, 'INVALID_CONFIG');
      value = 1;
    } else {
      value = Number(String(raw).trim());
      if (!Number.isFinite(value)) throw new ActionError(`Metric value "${raw}" is not a number`, 'INVALID_CONFIG');
    }
    if (type === 'timer' && value < 0) throw new ActionError('A timer value cannot be negative', 'INVALID_CONFIG');
    const labels = parseLabels(pick(cfg, 'labels'));
    const payload = { name, type, value, labels };
    if (ctx.dryRun) return dry(`would record ${type} "${name}" = ${value}`, payload);
    const out = await guard(() => needServices().recordMetric({ tenantId: tenantOf(ctx), actorUserId: ctx.actorUserId, ...payload, workflowId: ctx.workflowId, executionId: ctx.executionId, ticketId: ctx.ticket?.id }));
    return { data: { ...payload, id: out.id }, message: `Recorded ${type} "${name}" = ${value}` };
  }

  // ------------------------------------------------------------------ channels

  async function resolveMemberEmails(cfg, ctx) {
    const tokens = splitList(pick(cfg, 'members', 'initialMembers')).slice(0, MAX_MEMBERS);
    const emails = [];
    for (const token of tokens) {
      if (EMAIL_RE.test(token)) { emails.push(token); continue; }
      const user = await resolveUserToken(ctx, token);
      if (!user?.email) throw new ActionError(`Channel member "${token}" is neither an e-mail address nor an active member of this tenant`, 'INVALID_CONFIG');
      emails.push(user.email);
    }
    return [...new Set(emails)];
  }

  const channelType = (cfg) => {
    const t = norm(pick(cfg, 'channelType', 'type') ?? 'slack');
    if (!CHANNEL_TYPES.includes(t)) throw new ActionError(`Unknown channel type "${t}" (use ${CHANNEL_TYPES.join(', ')})`, 'INVALID_CONFIG');
    return t;
  };

  function conferenceUrl(name) {
    return `https://meet.jit.si/${channelSlug(name)}-${crypto.randomBytes(4).toString('hex')}`;
  }

  async function create_channel(cfg, ctx) {
    const type = channelType(cfg);
    const target = varName(cfg, 'channel');
    const ticket = ctx.ticket || {};
    const pattern = String(pick(cfg, 'namePattern', 'name') ?? '').trim() || `ticket-${String(ticket.id || 'workflow').slice(0, 12)}`;
    const name = channelSlug(pattern);
    const members = await resolveMemberEmails(cfg, ctx);
    const announce = truthy(pick(cfg, 'announce'), true);
    const isPrivate = truthy(pick(cfg, 'private', 'isPrivate'), false);

    if (ctx.dryRun) return dry(`would create the ${type} ${type === 'conference' ? 'room' : 'channel'} "${name}"${members.length ? ` and invite ${members.length} member(s)` : ''}`, { type, name, members });

    let channel;
    let notInvited = [];
    if (type === 'slack') {
      const created = await guard(() => needServices().slackCreateChannel({ tenantId: tenantOf(ctx), name, isPrivate, topic: ticket.title ? `Ticket ${ticket.id}: ${clip(ticket.title, 150)}` : undefined }));
      const ch = created.channel || {};
      if (!ch.id) throw new ActionError('Slack did not return the new channel', 'SLACK_FAILED');
      channel = { type, id: ch.id, name: ch.name || name, url: `https://slack.com/app_redirect?channel=${ch.id}`, invited: [] };
      if (members.length > 0) {
        try {
          await guard(() => needServices().slackInvite({ tenantId: tenantOf(ctx), channel: ch.id, emails: members }));
          channel.invited = members;
        } catch (e) { notInvited = members.map((m) => ({ member: m, reason: e.message })); }
      }
    } else if (type === 'conference') {
      const url = conferenceUrl(name);
      channel = { type, id: url, name, url, invited: [] };
      if (members.length > 0 && notifier?.sendEmail) {
        try {
          await notifier.sendEmail({ tenantId: tenantOf(ctx), to: members.join(', '), subject: `Conference bridge: ${clip(ticket.title || name, 120)}`, html: `<p>Join the conference bridge for ${escapeHtml(clip(ticket.title || name, 120))}:</p><p><a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>` });
          channel.invited = members;
        } catch (e) { notInvited = members.map((m) => ({ member: m, reason: e.message })); }
      } else if (members.length > 0) notInvited = members.map((m) => ({ member: m, reason: 'no e-mail delivery configured' }));
    } else {
      // Teams incoming webhooks cannot create channels: the action opens a meeting room and announces it in the connected Teams channel
      const url = conferenceUrl(name);
      await guard(() => needServices().teamsSend({
        tenantId: tenantOf(ctx), title: `Room opened: ${clip(ticket.title || name, 120)}`, message: `A conference room was opened for ${ticket.id ? `ticket ${ticket.id}` : 'this workflow'}. Join: ${url}`,
        actions: [{ title: 'Join room', url }]
      }));
      channel = { type, id: url, name, url, invited: [] };
    }
    setVar(ctx, target, channel);
    let announced = false;
    if (announce && ticket.id) {
      try {
        await internalComment(`${type === 'slack' ? `Slack channel #${channel.name} created` : type === 'teams' ? 'Teams room announced' : 'Conference bridge opened'}: ${channel.url}${channel.invited.length ? `\nInvited: ${channel.invited.join(', ')}` : ''}${notInvited.length ? `\nCould not invite: ${notInvited.map((n) => `${n.member} (${clip(n.reason, 80)})`).join('; ')}` : ''}`, ctx);
        announced = true;
      } catch { /* the channel exists; the note is best effort */ }
    }
    return { data: { ...channel, notInvited, announced }, message: `${type === 'slack' ? `Slack channel #${channel.name} created` : type === 'teams' ? 'Teams room opened and announced' : 'Conference room opened'}${channel.invited.length ? `, ${channel.invited.length} invited` : ''}${notInvited.length ? `, ${notInvited.length} not invited` : ''}` };
  }

  async function archive_channel(cfg, ctx) {
    const type = channelType(cfg);
    const exportHistory = truthy(pick(cfg, 'exportHistory'), true);
    const ref = String(pick(cfg, 'channelId', 'channel', 'name') ?? ctx.vars?.channel?.id ?? '').trim();
    if (!ref) throw new ActionError('No channel to archive: set the channel id or name (or create it earlier in the same workflow run)', 'INVALID_CONFIG');

    if (type !== 'slack') {
      // conference rooms and Teams announcements have no object to archive: the action records that the room is closed
      if (ctx.dryRun) return dry(`would record that the ${type} room is closed`, { type, channel: ref });
      if (ctx.ticket?.id) await internalComment(`${type === 'teams' ? 'Teams room' : 'Conference bridge'} closed: ${ref}`, ctx);
      return { data: { type, channel: ref, archived: false }, message: `${type === 'teams' ? 'Teams room' : 'Conference bridge'} marked closed on the ticket (there is nothing to archive on that platform)` };
    }
    if (ctx.dryRun) return dry(`would ${exportHistory ? 'copy the history to the ticket and ' : ''}archive Slack channel ${ref}`, { type, channel: ref, exportHistory });

    let exported = 0;
    if (exportHistory) {
      const history = await guard(() => needServices().slackHistory({ tenantId: tenantOf(ctx), channel: ref, limit: 200 }));
      const messages = Array.isArray(history.messages) ? history.messages : [];
      exported = messages.length;
      if (ctx.ticket?.id && messages.length > 0) {
        const text = messages.map((m) => `[${new Date(Number(m.ts) * 1000).toISOString().replace('T', ' ').slice(0, 16)}] ${m.user || 'unknown'}: ${String(m.text).replace(/\s+/g, ' ')}`).join('\n');
        await internalComment(`Slack channel ${ref} history (${messages.length} messages):\n${text}`, ctx);
      }
    }
    const done = await guard(() => needServices().slackArchiveChannel({ tenantId: tenantOf(ctx), channel: ref }));
    return { data: { type, channel: ref, archived: true, exported, ok: done?.ok ?? true }, message: `Slack channel ${ref} archived${exportHistory ? `, ${exported} message(s) copied to the ticket` : ''}` };
  }

  // ------------------------------------------------------------------ CMDB

  async function cmdb_update(cfg, ctx) {
    const item = String(pick(cfg, 'itemId', 'ciId', 'configurationItemId', 'item', 'ciName') ?? '').trim();
    if (!item) throw new ActionError('No configuration item configured (id or exact name)', 'INVALID_CONFIG');
    const field = norm(pick(cfg, 'field') ?? 'status');
    if (!CI_FIELDS.includes(field)) throw new ActionError(`Unknown field "${field}" (use ${CI_FIELDS.join(', ')})`, 'INVALID_CONFIG');
    const rawValue = pick(cfg, 'value');
    if (rawValue === undefined) throw new ActionError('No new value configured', 'INVALID_CONFIG');
    const value = String(rawValue);
    const itemType = String(pick(cfg, 'itemType') ?? '').trim();
    const info = { item, field, value };

    if (ctx.dryRun) {
      const ci = await db.query(
        'SELECT id, name, type, status FROM configuration_items WHERE tenant_id = $1 AND (id::text = $2 OR LOWER(name) = LOWER($2)) LIMIT 2', [tenantOf(ctx), item]);
      if (ci.rows.length === 0) throw new ActionError(`Configuration item "${item}" does not exist in this tenant (matched by id or exact name)`, 'CI_NOT_FOUND');
      if (ci.rows.length > 1) throw new ActionError(`Configuration item name "${item}" is ambiguous; use the id`, 'INVALID_CONFIG');
      return dry(`would set ${field} of "${ci.rows[0].name}" to "${clip(value, 60)}"`, { ...info, ci: ci.rows[0].name, ciId: ci.rows[0].id });
    }
    let out;
    try {
      out = await guard(() => needServices().cmdbUpdate({
        tenantId: tenantOf(ctx), actorUserId: ctx.actorUserId, item, itemType, field, value,
        context: { workflowId: ctx.workflowId, executionId: ctx.executionId, ticketId: ctx.ticket?.id }
      }));
    } catch (e) {
      if (/does not exist|ambiguous/.test(e.message)) throw new ActionError(e.message, /ambiguous/.test(e.message) ? 'INVALID_CONFIG' : 'CI_NOT_FOUND');
      throw e;
    }
    if (ctx.ticket?.id) {
      try { await withTx((client) => recordActivity(client, ctx, ctx.ticket.id, 'ci_updated', { description: `Updated configuration item ${out.name}: ${field} = ${clip(value, 80)}`, configuration_item_id: out.id, field })); } catch { /* audited in the CMDB already */ }
    }
    return { data: { ...info, ci: out.name, ciId: out.id, oldValue: out.oldValue ?? null, changed: out.changed !== false }, message: out.changed === false ? `"${out.name}" already had ${field} "${clip(value, 60)}"` : `Updated ${field} of "${out.name}"` };
  }

  return {
    executors: { ai_classify, ai_suggest, create_document, send_survey, update_metrics, create_channel, archive_channel, cmdb_update },
    waitTypes: EXTRA_WAIT_TYPES,
    resolveWait
  };
}
