/**
 * Workflow actions that need more than a single ticket update: escalation, ticket / sub-task creation,
 * team + round-robin + least-busy + skill based assignment, SLA policy linking, approvals, durable
 * "wait until", knowledge-base suggestions, CI linking and SMS.
 *
 * Same contract as workflowActions.js: tenant scoped, audited in ticket_activities, and an action either
 * does what it says or throws (the node fails). Dry runs (ctx.dryRun) only read.
 * Wired in by createActionRunner(); it receives the shared helpers instead of importing them.
 */

import { ActionError, MAX_WAIT_MS, pausedResult } from './workflowErrors.js';
import { parseDurationMs } from './workflowUtils.js';
import { resolveRunAt, ScheduleError } from './workflowTime.js';
import { createRequire } from 'node:module';

// sla-service owns the SLA maths (business hours, holidays, pauses); reuse its pure engine instead of copying it
const slaEngine = createRequire(import.meta.url)('../sla-service/sla-engine.cjs');

const PRIORITY_LADDER = ['low', 'medium', 'high', 'critical'];
const E164_RE = /^\+[1-9]\d{6,14}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SMS_RECIPIENTS = 5;
const MAX_SUBTASK_DEPTH = 5;
const ASSIGNABLE_ROLES = ['agent', 'tenant_admin'];
const CI_LINK_TYPES = ['affected', 'related', 'caused_by', 'impacted'];

/**
 * Escalation levels (the builder's "Escalation level"). Who a level means is resolved in this order:
 *  1. tenant setting `escalationLevels.L1..L4` (tenant_settings.settings): a user id or e-mail, `role:<role>`, `team_manager`,
 *     or a list of those; the first one that resolves to an active member other than the current assignee wins;
 *  2. an active agent/admin of the tenant whose job title matches the level (users.job_title matches a `titles` word, case-insensitive), least busy first;
 *  3. fallback: L1 the manager of the assignee's / ticket's team, L2 the team manager then a tenant admin, L3 and L4 a tenant admin.
 */
export const ESCALATION_LEVELS = Object.freeze({
  L1: { rank: 1, label: 'Team lead', titles: ['team lead', 'lead', 'supervisor'] },
  L2: { rank: 2, label: 'Manager', titles: ['manager'] },
  L3: { rank: 3, label: 'Director', titles: ['director', 'head of'] },
  L4: { rank: 4, label: 'Executive', titles: ['executive', 'chief', 'cto', 'ceo', 'coo', 'cio', 'vp', 'vice president', 'president'] }
});
export const ESCALATION_REASONS = Object.freeze({
  sla_breach: 'SLA breach risk', customer_request: 'Customer request', complexity: 'High complexity',
  vip_customer: 'VIP customer', priority_change: 'Priority change'
});

export function createAdvancedExecutors(h) {
  const { db, withTx, recordActivity, mutateTicket, tenantOf, ticketIdOf, pick, splitList, normalizeTags, normalizePriority, dry, resolveUserToken, lookupUser, deps, executors } = h;

  const truthy = (v, dflt = false) => (v === undefined || v === null || v === '' ? dflt : v === true || v === 'true');
  const asTime = (v) => (v instanceof Date ? v.toISOString() : v);

  // ------------------------------------------------------------------ lookups

  async function resolveTeam(ctx, token) {
    const res = await db.query(
      'SELECT id, name, manager_id FROM teams WHERE tenant_id = $1 AND (id::text = $2 OR LOWER(name) = LOWER($2)) LIMIT 2',
      [tenantOf(ctx), String(token).trim()]
    );
    if (res.rows.length === 0) throw new ActionError(`Team "${token}" does not exist in this tenant (matched by id or name)`, 'TEAM_NOT_FOUND');
    if (res.rows.length > 1) throw new ActionError(`Team name "${token}" is ambiguous; use the team id`, 'INVALID_CONFIG');
    return res.rows[0];
  }

  async function managerOf(ctx, ticket) {
    // the manager of the assignee's team, else of the ticket's team
    const t = ticket || ctx.ticket || {};
    const res = await db.query(
      `SELECT tm.manager_id
         FROM teams tm
        WHERE tm.tenant_id = $1
          AND (tm.id = (SELECT u.team_id FROM users u WHERE u.id = $2) OR tm.id::text = $3)
        ORDER BY (tm.id = (SELECT u.team_id FROM users u WHERE u.id = $2)) DESC NULLS LAST
        LIMIT 1`,
      [tenantOf(ctx), t.assigned_to || null, t.team_id ? String(t.team_id) : '']
    );
    const id = res.rows[0]?.manager_id;
    return id ? lookupUser(ctx, id) : null;
  }

  /** Active agents (optionally of one team) with their number of open tickets. */
  async function candidateAgents(runner, tenantId, teamId) {
    const params = [tenantId];
    let teamFilter = '';
    if (teamId) { params.push(teamId); teamFilter = `AND u.team_id = $${params.length}`; }
    const res = await runner.query(
      `SELECT u.id, u.name, u.skills, COUNT(t.id)::int AS open_count
         FROM users u
         JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $1
         LEFT JOIN tickets t ON t.assigned_to = u.id AND t.tenant_id = $1 AND t.status IN ('open', 'in_progress', 'waiting')
        WHERE m.role::text = ANY(ARRAY['${ASSIGNABLE_ROLES.join("','")}']) AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true) ${teamFilter}
        GROUP BY u.id
        ORDER BY u.id`,
      params
    );
    return res.rows;
  }

  const leastBusy = (agents) => [...agents].sort((a, b) => a.open_count - b.open_count || (a.id < b.id ? -1 : 1))[0] || null;

  function userSkills(u) {
    return String(u.skills || '').split(/[,;\n]/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  }

  /**
   * Pick the assignee for a strategy. `runner` is the transaction client (cursor row is locked) or the pool (dry run).
   * Returns {agent, candidates, skills}.
   */
  async function selectAssignee(runner, ctx, { strategy, team, skills, lockCursor }) {
    const tenantId = tenantOf(ctx);
    const agents = await candidateAgents(runner, tenantId, team?.id);
    const where = team ? `team "${team.name}"` : 'this tenant';
    if (agents.length === 0) throw new ActionError(`No active agent available in ${where}`, 'NO_ASSIGNEE');

    if (strategy === 'least_busy') return { agent: leastBusy(agents), candidates: agents.length };

    if (strategy === 'skill_based') {
      let wanted = skills;
      if (wanted.length === 0) {
        const t = ctx.ticket || {};
        wanted = [t.category, ...(Array.isArray(t.tags) ? t.tags : [])].filter(Boolean).map((s) => String(s).trim().toLowerCase());
      }
      if (wanted.length === 0) throw new ActionError('Skill based assignment needs skills in the action, or a ticket category/tags to match', 'INVALID_CONFIG');
      const matching = agents.filter((a) => {
        const have = userSkills(a);
        return wanted.some((w) => have.includes(w));
      });
      if (matching.length === 0) throw new ActionError(`No agent in ${where} has any of the skills: ${wanted.join(', ')}`, 'NO_ASSIGNEE');
      return { agent: leastBusy(matching), candidates: matching.length, skills: wanted };
    }

    if (strategy === 'round_robin') {
      const scope = team ? `team:${team.id}` : 'tenant';
      if (lockCursor) {
        await runner.query('INSERT INTO workflow_assignment_cursors (tenant_id, scope) VALUES ($1, $2) ON CONFLICT DO NOTHING', [tenantId, scope]);
      }
      const cur = await runner.query(
        `SELECT last_user_id FROM workflow_assignment_cursors WHERE tenant_id = $1 AND scope = $2${lockCursor ? ' FOR UPDATE' : ''}`,
        [tenantId, scope]
      );
      const last = cur.rows[0]?.last_user_id || null;
      const sorted = [...agents].sort((a, b) => (a.id < b.id ? -1 : 1));
      const next = (last && sorted.find((a) => a.id > last)) || sorted[0];
      if (lockCursor) {
        await runner.query('UPDATE workflow_assignment_cursors SET last_user_id = $3, updated_at = NOW() WHERE tenant_id = $1 AND scope = $2', [tenantId, scope, next.id]);
      }
      return { agent: next, candidates: sorted.length, scope };
    }

    throw new ActionError(`Unknown assignment strategy "${strategy}"`, 'INVALID_CONFIG');
  }

  async function assignByStrategy(cfg, ctx, strategy, { teamRequired = false } = {}) {
    const teamToken = pick(cfg, 'team', 'teamId', 'teamName');
    if (teamRequired && teamToken === undefined) throw new ActionError('No team configured', 'INVALID_CONFIG');
    const team = teamToken !== undefined ? await resolveTeam(ctx, teamToken) : null;
    const skills = splitList(pick(cfg, 'skills', 'skill', 'requiredSkills')).map((s) => s.toLowerCase());
    let picked = null;

    const r = await mutateTicket(ctx, {}, 'assigned', { assignmentType: strategy, ...(team ? { teamId: team.id, team: team.name } : {}) }, {
      beforeWrite: async (client) => {
        picked = await selectAssignee(client, ctx, { strategy, team, skills, lockCursor: true });
        return { assigned_to: picked.agent.id, ...(team ? { team_id: team.id } : {}) };
      },
      dryChanges: async () => {
        picked = await selectAssignee(db, ctx, { strategy, team, skills, lockCursor: false });
        return { assigned_to: picked.agent.id, ...(team ? { team_id: team.id } : {}) };
      }
    });
    const data = { ticketId: ticketIdOf(ctx), assigneeId: picked?.agent.id, assigneeName: picked?.agent.name, assignmentType: strategy, teamId: team?.id, candidates: picked?.candidates, changed: r.changed };
    const msg = `${strategy.replace('_', ' ')}: ${picked?.agent.name || picked?.agent.id}${team ? ` (team ${team.name})` : ''}`;
    return ctx.dryRun ? dry(`would assign via ${msg}`, data) : { data, message: `Assigned via ${msg}` };
  }

  async function notifyUsers(ctx, userIds, { title, message }, channels = ['in_app']) {
    const out = { sent: [], failed: [] };
    const ids = [...new Set(userIds.filter(Boolean))];
    if (ids.length === 0) return out;
    if (!deps.notifier) { out.failed.push({ error: 'Notification service is not configured' }); return out; }
    const ticketId = ctx.ticket?.id;
    for (const id of ids) {
      try {
        await deps.notifier.sendNotification(tenantOf(ctx), id, {
          title: String(title).slice(0, 200),
          message: String(message).slice(0, 2000),
          notificationType: 'workflow_notification',
          priority: 2,
          actionUrl: ticketId ? `/tickets/${ticketId}` : '/workflows',
          actionText: ticketId ? 'View ticket' : 'Open workflows',
          sourceEntityType: ticketId ? 'ticket' : undefined,
          sourceEntityId: ticketId && UUID_RE.test(String(ticketId)) ? ticketId : undefined,
          channels
        });
        out.sent.push(id);
      } catch (e) {
        out.failed.push({ userId: id, error: e.message });
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ escalate

  const nextPriority = (p) => PRIORITY_LADDER[Math.min(PRIORITY_LADDER.indexOf(p) + 1, PRIORITY_LADDER.length - 1)] || 'high';

  async function resolveEscalationTarget(cfg, ctx) {
    const token = pick(cfg, 'escalateTo', 'escalationUser', 'assignee', 'assigneeId', 'user');
    const teamToken = pick(cfg, 'team', 'teamId', 'teamName');
    if (token !== undefined) {
      if (String(token).trim().toLowerCase() === 'manager') {
        const mgr = await managerOf(ctx);
        if (!mgr) throw new ActionError('The ticket assignee/team has no manager to escalate to; choose a specific user', 'ASSIGNEE_NOT_FOUND');
        return { user: mgr, how: 'manager' };
      }
      const u = await resolveUserToken(ctx, token);
      if (!u) throw new ActionError(`Escalation target "${token}" is not an active member of this tenant`, 'ASSIGNEE_NOT_FOUND');
      return { user: u, how: 'user' };
    }
    if (teamToken !== undefined) {
      const team = await resolveTeam(ctx, teamToken);
      if (!team.manager_id) throw new ActionError(`Team "${team.name}" has no manager; set a team manager or an escalation user`, 'ASSIGNEE_NOT_FOUND');
      const mgr = await lookupUser(ctx, team.manager_id);
      if (!mgr) throw new ActionError(`The manager of team "${team.name}" is not an active member of this tenant`, 'ASSIGNEE_NOT_FOUND');
      return { user: mgr, how: 'team_manager', team };
    }
    return null;
  }

  function parseLevel(raw) {
    if (raw === undefined) return null;
    const m = /^l?\s*([1-4])$/i.exec(String(raw).trim());
    if (!m) throw new ActionError(`Invalid escalation level "${raw}". Allowed: L1 (team lead), L2 (manager), L3 (director), L4 (executive)`, 'INVALID_CONFIG');
    return `L${m[1]}`;
  }

  /** `reasonCode` (new) or, for workflows saved by the old builder, a `reason` that is one of the reason codes. */
  function parseReason(cfg) {
    const rawCode = pick(cfg, 'reasonCode');
    const reasonField = pick(cfg, 'reason', 'message', 'details');
    let code = rawCode !== undefined ? String(rawCode).trim().toLowerCase() : null;
    let text = pick(cfg, 'notes');
    if (code === null && reasonField !== undefined && Object.prototype.hasOwnProperty.call(ESCALATION_REASONS, String(reasonField).trim().toLowerCase())) {
      code = String(reasonField).trim().toLowerCase();
    } else if (reasonField !== undefined) {
      text = text !== undefined ? `${reasonField}\n${text}` : reasonField;
    }
    if (code !== null && !Object.prototype.hasOwnProperty.call(ESCALATION_REASONS, code)) {
      throw new ActionError(`Invalid escalation reason "${rawCode}". Allowed: ${Object.keys(ESCALATION_REASONS).join(', ')}`, 'INVALID_CONFIG');
    }
    return { code, notes: text !== undefined ? String(text).trim().slice(0, 500) : '' };
  }

  async function levelCandidatesByTitle(ctx, level, excludeIds) {
    const res = await db.query(
      `SELECT u.id, u.email, u.name, COUNT(t.id)::int AS open_count
         FROM users u
         JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $1
         LEFT JOIN tickets t ON t.assigned_to = u.id AND t.tenant_id = $1 AND t.status IN ('open', 'in_progress', 'waiting')
        WHERE m.role::text = ANY($2) AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true)
          AND u.id <> ALL($3::uuid[]) AND u.job_title ~* ANY($4)
        GROUP BY u.id
        ORDER BY open_count ASC, u.id ASC
        LIMIT 1`,
      [tenantOf(ctx), ['agent', 'tenant_admin', 'global_admin'], excludeIds, ESCALATION_LEVELS[level].titles.map((t) => `\\m${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\M`)]
    );
    return res.rows[0] || null;
  }

  async function tenantAdmin(ctx, excludeIds) {
    const res = await db.query(
      `SELECT u.id, u.email, u.name, COUNT(t.id)::int AS open_count
         FROM users u
         JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $1
         LEFT JOIN tickets t ON t.assigned_to = u.id AND t.tenant_id = $1 AND t.status IN ('open', 'in_progress', 'waiting')
        WHERE m.role::text = ANY($2) AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true) AND u.id <> ALL($3::uuid[])
        GROUP BY u.id, m.role
        ORDER BY (m.role::text = 'tenant_admin') DESC, open_count ASC, u.id ASC
        LIMIT 1`,
      [tenantOf(ctx), ['tenant_admin', 'global_admin'], excludeIds]
    );
    return res.rows[0] || null;
  }

  async function resolveConfiguredLevelTarget(ctx, level, excludeIds) {
    if (!deps.tenantSettings?.get) return null;
    let settings = {};
    try { settings = await deps.tenantSettings.get(tenantOf(ctx)); } catch { return null; }
    const raw = settings?.escalationLevels?.[level];
    const tokens = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const token of tokens.map(String)) {
      let user = null;
      if (token === 'team_manager') user = await managerOf(ctx);
      else if (token.startsWith('role:')) {
        const role = token.slice(5);
        const res = await db.query(
          `SELECT u.id, u.email, u.name FROM users u JOIN tenant_memberships m ON m.user_id = u.id AND m.tenant_id = $1
            WHERE m.role::text = $2 AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true) AND u.id <> ALL($3::uuid[])
            ORDER BY u.id LIMIT 1`,
          [tenantOf(ctx), role, excludeIds]
        );
        user = res.rows[0] || null;
      } else user = await lookupUser(ctx, token);
      if (user && !excludeIds.includes(user.id)) return { user, how: 'configured_level' };
    }
    return null;
  }

  async function resolveLevelTarget(ctx, level) {
    const current = ctx.ticket?.assigned_to;
    const exclude = current ? [current] : [];
    const configured = await resolveConfiguredLevelTarget(ctx, level, exclude);
    if (configured) return configured;
    const byTitle = await levelCandidatesByTitle(ctx, level, exclude);
    if (byTitle) return { user: byTitle, how: 'job_title' };
    const chain = { L1: ['team_manager'], L2: ['team_manager', 'admin'], L3: ['admin'], L4: ['admin'] }[level];
    for (const step of chain) {
      const u = step === 'team_manager' ? await managerOf(ctx) : await tenantAdmin(ctx, exclude);
      if (u && !exclude.includes(u.id)) return { user: u, how: step === 'team_manager' ? 'team_manager' : 'tenant_admin' };
    }
    throw new ActionError(
      `No ${level} (${ESCALATION_LEVELS[level].label.toLowerCase()}) found for this ticket. Give a user a matching job title, set tenant setting escalationLevels.${level}, or choose a specific user`,
      'ASSIGNEE_NOT_FOUND'
    );
  }

  async function stakeholders(ctx, ticketRow, previousAssignee, target) {
    const ids = [target?.user.id, previousAssignee, ticketRow?.assigned_to];
    try {
      const people = await db.query('SELECT created_by FROM tickets WHERE id = $1 AND tenant_id = $2', [ticketRow?.id || ticketIdOf(ctx), tenantOf(ctx)]);
      ids.push(people.rows[0]?.created_by);
      const watchers = await db.query(
        `SELECT w.user_id FROM ticket_watchers w JOIN tenant_memberships m ON m.user_id = w.user_id AND m.tenant_id = $2 AND COALESCE(m.is_active, true)
          WHERE w.ticket_id = $1`,
        [ticketRow?.id || ticketIdOf(ctx), tenantOf(ctx)]
      );
      for (const w of watchers.rows) ids.push(w.user_id);
    } catch (e) {
      console.warn(`[workflow] could not load escalation stakeholders: ${e.message}`);
    }
    return ids.filter(Boolean);
  }

  async function escalate(cfg, ctx) {
    const raise = truthy(cfg.raisePriority, true);
    const explicit = pick(cfg, 'priority', 'newPriority');
    const explicitPriority = explicit !== undefined ? normalizePriority(explicit) : null;
    const levelName = parseLevel(pick(cfg, 'level', 'escalationLevel'));
    const { code: reasonCode, notes } = parseReason(cfg);
    let target = await resolveEscalationTarget(cfg, ctx);
    if (!target && levelName) target = await resolveLevelTarget(ctx, levelName);
    if (!raise && !explicitPriority && !target) {
      throw new ActionError('Escalation needs a target (user, "manager", team or a level) and/or a priority change', 'INVALID_CONFIG');
    }
    const reasonLabel = reasonCode ? ESCALATION_REASONS[reasonCode] : '';
    const reason = [reasonLabel, notes].filter(Boolean).join(': ').slice(0, 500) || 'Escalated by workflow';
    const notifyAll = truthy(cfg.notifyAll, false);
    const notify = notifyAll || truthy(cfg.notify, true);
    const levelRank = levelName ? ESCALATION_LEVELS[levelName].rank : null;
    const extra = {
      reason,
      ...(levelName ? { level: levelName, levelLabel: ESCALATION_LEVELS[levelName].label } : {}),
      ...(reasonCode ? { reasonCode } : {}),
      ...(notes ? { notes } : {}),
      ...(target ? { escalatedTo: target.user.id, how: target.how } : {})
    };
    let level = levelRank || 1;

    const changes = (before) => ({
      ...(explicitPriority ? { priority: explicitPriority } : raise ? { priority: nextPriority(before.priority) } : {}),
      ...(target ? { assigned_to: target.user.id, ...(target.team ? { team_id: target.team.id } : {}) } : {})
    });

    const r = await mutateTicket(ctx, {}, 'escalated', extra, {
      always: true,
      beforeWrite: async (client, before) => {
        if (!levelRank) {
          const lv = await client.query('SELECT COALESCE(MAX(escalation_level), 0) + 1 AS level FROM ticket_escalations WHERE ticket_id = $1 AND tenant_id = $2', [before.id, tenantOf(ctx)]);
          level = Number(lv.rows[0]?.level) || 1;
        }
        return changes(before);
      },
      dryChanges: async (before) => changes(before),
      afterWrite: async (client, { before, row }) => {
        await client.query(
          `INSERT INTO ticket_escalations (ticket_id, tenant_id, from_user_id, to_user_id, escalation_level, reason, escalated_at, reason_code, notes, source)
           VALUES ($1, $2, $3, $4, $5, $6, NOW(), $7, $8, 'workflow')`,
          [before.id, tenantOf(ctx), before.assigned_to || null, row.assigned_to || null, level, reason, reasonCode, notes || null]
        );
        if (levelRank) {
          await client.query(
            'UPDATE tickets SET escalation_level = GREATEST(COALESCE(escalation_level, 0), $3) WHERE id = $1 AND tenant_id = $2',
            [before.id, tenantOf(ctx), levelRank]
          );
        }
      }
    });

    const data = {
      ticketId: ticketIdOf(ctx), level: ctx.dryRun ? levelRank : level, levelName, reasonCode, reason,
      priority: { from: r.before.priority, to: ctx.ticket?.priority ?? r.row?.priority },
      assignedTo: ctx.ticket?.assigned_to ?? null, how: target?.how,
      ...(target ? { escalatedTo: { id: target.user.id, name: target.user.name || null } } : {})
    };
    const levelText = levelName ? `${levelName} (${ESCALATION_LEVELS[levelName].label.toLowerCase()})` : `level ${level}`;
    if (ctx.dryRun) {
      return dry(`would escalate ticket to ${levelText} (${data.priority.from} -> ${data.priority.to}${target ? `, reassign to ${target.user.name || target.user.id}` : ''}${notifyAll ? ', notify all stakeholders' : ''})`, data);
    }

    let notification = { sent: [], failed: [] };
    if (notify) {
      const recipients = notifyAll
        ? await stakeholders(ctx, r.row || { id: ticketIdOf(ctx) }, r.before.assigned_to, target)
        : [target?.user.id, r.before.assigned_to].filter(Boolean);
      notification = await notifyUsers(ctx, recipients, {
        title: `Ticket escalated${levelName ? ` to ${levelName}` : ''}: ${ctx.ticket?.title || r.before.id}`.slice(0, 200),
        message: `${reason}\nPriority is now ${data.priority.to}.`
      }, notifyAll ? ['in_app', 'email'] : undefined);
    }
    const warn = notification.failed.length ? ` (${notification.failed.length} notification(s) failed)` : '';
    return { data: { ...data, notification }, message: `Escalated to ${levelText}: priority ${data.priority.from} -> ${data.priority.to}${target ? `, assigned to ${target.user.name || target.user.id}` : ''}${warn}` };
  }

  // ------------------------------------------------------------------ create ticket / sub-task

  function parseDue(raw) {
    if (raw === undefined) return null;
    try { return new Date(resolveRunAt(raw)); } catch (e) { throw new ActionError(`Invalid due date "${raw}"`, 'INVALID_CONFIG'); }
  }

  async function createTicketRow(ctx, f) {
    const tenantId = tenantOf(ctx);
    if (!ctx.actorUserId) throw new ActionError('Workflow has no owner user to create the ticket as', 'NO_ACTOR');
    if (deps.checkTicketQuota) {
      const q = await deps.checkTicketQuota(tenantId);
      if (q && q.allowed === false) throw new ActionError(`Your plan's ticket limit is reached (${q.current}/${q.limit})`, 'QUOTA_EXCEEDED');
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const row = await withTx(async (client) => {
          const max = await client.query("SELECT COALESCE(MAX(SUBSTRING(id FROM 6)::int), 0) AS max_number FROM tickets WHERE id ~ '^TICK-[0-9]+$'");
          const id = `TICK-${String(parseInt(max.rows[0].max_number, 10) + 1).padStart(3, '0')}`;
          const ins = await client.query(
            `INSERT INTO tickets (id, title, description, category, priority, status, created_by, assigned_to, tenant_id, tags, due_date, team_id, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10, $11, NOW(), NOW())
             RETURNING *`,
            [id, f.title, f.description, f.category, f.priority, ctx.actorUserId, f.assigneeId || null, tenantId, f.tags, f.dueDate || null, f.teamId || null]
          );
          if (f.parentId) {
            // same parent/child model the ticket links UI uses: the source is the parent, the target the child
            await client.query(
              "INSERT INTO ticket_links (tenant_id, source_ticket_id, target_ticket_id, link_type, created_by) VALUES ($1, $2, $3, 'parent', $4)",
              [tenantId, f.parentId, id, ctx.actorUserId]
            );
          }
          await recordActivity(client, ctx, id, 'created', { createdBy: 'workflow', parentTicketId: f.parentId || null, assignedTo: f.assigneeId || null });
          const sourceId = f.parentId || ctx.ticket?.id;
          if (sourceId) await recordActivity(client, ctx, sourceId, f.parentId ? 'subtask_created' : 'workflow_ticket_created', { childTicketId: id, title: f.title });
          return { ...ins.rows[0], parent_ticket_id: f.parentId || null };
        });
        if (deps.afterTicketCreate) {
          try { await deps.afterTicketCreate({ tenantId, ticket: row, actorUserId: ctx.actorUserId }); }
          catch (e) { console.warn(`[workflow] post-create hook failed for ticket ${row.id}: ${e.message}`); }
        }
        return row;
      } catch (e) {
        if (e.code === '23505' && attempt < 5) continue; // another request took the same number
        throw e;
      }
    }
  }

  async function buildNewTicket(cfg, ctx, { parent } = {}) {
    const title = String(pick(cfg, 'title', 'subject', 'name') ?? '').trim().slice(0, 500);
    if (!title) throw new ActionError('Ticket title is empty', 'INVALID_CONFIG');
    const description = String(pick(cfg, 'description', 'details', 'body', 'message') ?? title).trim().slice(0, 20_000);
    const category = String(pick(cfg, 'category') ?? parent?.category ?? ctx.ticket?.category ?? 'General').trim().slice(0, 100);
    const priorityRaw = pick(cfg, 'priority');
    const priority = priorityRaw !== undefined ? normalizePriority(priorityRaw) : (parent?.priority && PRIORITY_LADDER.includes(parent.priority) ? parent.priority : 'medium');
    let assigneeId = null;
    const token = pick(cfg, 'assignee', 'assigneeId', 'assigned_to');
    if (token !== undefined) {
      if (String(token).trim().toLowerCase() === 'inherit') assigneeId = parent?.assigned_to || ctx.ticket?.assigned_to || null;
      else if (!['unassigned', 'none'].includes(String(token).trim().toLowerCase())) {
        const u = await resolveUserToken(ctx, token);
        if (!u) throw new ActionError(`Assignee "${token}" is not an active member of this tenant`, 'ASSIGNEE_NOT_FOUND');
        assigneeId = u.id;
      }
    }
    const teamToken = pick(cfg, 'team', 'teamId', 'teamName');
    const team = teamToken !== undefined ? await resolveTeam(ctx, teamToken) : null;
    return {
      title, description, category, priority, assigneeId, tags: normalizeTags(pick(cfg, 'tags', 'tag')),
      dueDate: parseDue(pick(cfg, 'dueDate', 'due_date')), teamId: team?.id || null, parentId: parent?.id || null
    };
  }

  async function create_ticket(cfg, ctx) {
    let parent = null;
    const parentToken = pick(cfg, 'parentTicketId', 'parent');
    if (parentToken !== undefined) parent = await loadParent(ctx, String(parentToken));
    const f = await buildNewTicket(cfg, ctx, { parent });
    if (ctx.dryRun) return dry(`would create ticket "${f.title}" (${f.priority}, ${f.category})`, { title: f.title, priority: f.priority, category: f.category, assigneeId: f.assigneeId, parentTicketId: f.parentId });
    const row = await createTicketRow(ctx, f);
    ctx.vars = { ...(ctx.vars || {}), createdTicketId: row.id };
    return { data: { ticketId: row.id, title: row.title, parentTicketId: row.parent_ticket_id, assigneeId: row.assigned_to }, message: `Created ticket ${row.id}` };
  }

  async function loadParent(ctx, id) {
    const res = await db.query('SELECT id, title, category, priority, assigned_to FROM tickets WHERE id = $1 AND tenant_id = $2', [id, tenantOf(ctx)]);
    if (res.rows.length === 0) throw new ActionError(`Parent ticket ${id} was not found in this tenant`, 'TICKET_NOT_FOUND');
    // sub-task depth guard (walk up the 'parent' links)
    let depth = 1;
    let cursor = id;
    while (cursor && depth <= MAX_SUBTASK_DEPTH) {
      const up = await db.query("SELECT source_ticket_id FROM ticket_links WHERE tenant_id = $1 AND target_ticket_id = $2 AND link_type = 'parent' LIMIT 1", [tenantOf(ctx), cursor]);
      cursor = up.rows[0]?.source_ticket_id;
      if (cursor) depth++;
    }
    if (depth > MAX_SUBTASK_DEPTH) throw new ActionError(`Sub-tasks can be nested at most ${MAX_SUBTASK_DEPTH} levels deep`, 'INVALID_CONFIG');
    return res.rows[0];
  }

  async function create_subtask(cfg, ctx) {
    const parentId = ticketIdOf(ctx);
    const parent = ctx.dryRun && ctx.ticket ? { id: parentId, ...ctx.ticket } : await loadParent(ctx, parentId);
    const f = await buildNewTicket(cfg, ctx, { parent });
    if (ctx.dryRun) return dry(`would create sub-task "${f.title}" under ${parentId}`, { title: f.title, priority: f.priority, parentTicketId: parentId });
    const row = await createTicketRow(ctx, f);
    ctx.vars = { ...(ctx.vars || {}), createdTicketId: row.id };
    return { data: { ticketId: row.id, parentTicketId: parentId, title: row.title }, message: `Created sub-task ${row.id} under ${parentId}` };
  }

  // ------------------------------------------------------------------ assignment by team

  async function assign_team(cfg, ctx) {
    const strategy = String(pick(cfg, 'strategy', 'teamStrategy', 'assignmentStrategy') || 'least_busy').toLowerCase().replace(/[\s-]+/g, '_');
    if (strategy === 'queue' || strategy === 'team_only') {
      const team = await resolveTeam(ctx, pick(cfg, 'team', 'teamId', 'teamName') ?? (() => { throw new ActionError('No team configured', 'INVALID_CONFIG'); })());
      const r = await mutateTicket(ctx, { team_id: team.id }, 'team_changed', { team: team.name });
      const data = { ticketId: ticketIdOf(ctx), teamId: team.id, team: team.name, changed: r.changed };
      return ctx.dryRun ? dry(`would move the ticket to the ${team.name} queue`, data) : { data, message: `Ticket moved to team ${team.name}` };
    }
    if (strategy === 'manager') {
      const team = await resolveTeam(ctx, pick(cfg, 'team', 'teamId', 'teamName') ?? (() => { throw new ActionError('No team configured', 'INVALID_CONFIG'); })());
      if (!team.manager_id) throw new ActionError(`Team "${team.name}" has no manager`, 'ASSIGNEE_NOT_FOUND');
      const mgr = await lookupUser(ctx, team.manager_id);
      if (!mgr) throw new ActionError(`The manager of team "${team.name}" is not an active member of this tenant`, 'ASSIGNEE_NOT_FOUND');
      const r = await mutateTicket(ctx, { assigned_to: mgr.id, team_id: team.id }, 'assigned', { assignmentType: 'team_manager', team: team.name });
      const data = { ticketId: ticketIdOf(ctx), assigneeId: mgr.id, teamId: team.id, changed: r.changed };
      return ctx.dryRun ? dry(`would assign to the manager of ${team.name}`, data) : { data, message: `Assigned to manager of ${team.name}` };
    }
    if (!['round_robin', 'least_busy', 'skill_based'].includes(strategy)) {
      throw new ActionError(`Unknown team strategy "${strategy}" (use round_robin, least_busy, skill_based, manager or queue)`, 'INVALID_CONFIG');
    }
    return assignByStrategy(cfg, ctx, strategy, { teamRequired: true });
  }

  // ------------------------------------------------------------------ SLA

  /**
   * Apply an SLA policy to the ticket: tickets.sla_policy_id + the due times, computed with sla-service's own engine
   * (business hours, holidays, pauses). sla-service re-selects the policy of every ticket by priority/category on each
   * evaluation, so a policy that it would not select for this ticket is refused here instead of being silently
   * replaced a few minutes later.
   */
  async function slaContext(runner, tenantId) {
    const [policies, holidays, tz] = await Promise.all([
      runner.query('SELECT * FROM sla_policies WHERE tenant_id = $1 AND COALESCE(is_active, true)', [tenantId]),
      runner.query("SELECT to_char(holiday_date, 'YYYY-MM-DD') AS d FROM sla_holidays WHERE tenant_id = $1", [tenantId]).catch(() => ({ rows: [] })),
      runner.query(
        `SELECT COALESCE(NULLIF(ts.settings->>'timezone', ''), NULLIF(t.settings->>'timezone', '')) AS tz
           FROM tenants t LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id WHERE t.id = $1 LIMIT 1`,
        [tenantId]
      ).catch(() => ({ rows: [] }))
    ]);
    return { policies: policies.rows, holidays: holidays.rows.map((r) => r.d), timezone: tz.rows[0]?.tz || null };
  }

  function chooseSlaPolicy(sctx, cfg, ticket) {
    const token = pick(cfg, 'policyId', 'policy', 'policyName', 'slaPolicy');
    const selected = slaEngine.pickPolicy(sctx.policies, ticket);
    if (token === undefined) {
      if (truthy(cfg.auto, false) || cfg.selection === 'auto') {
        if (!selected) throw new ActionError('No active SLA policy matches this ticket priority/category', 'POLICY_NOT_FOUND');
        return selected;
      }
      throw new ActionError('Choose an SLA policy (or enable automatic selection)', 'INVALID_CONFIG');
    }
    const t = String(token).trim().toLowerCase();
    const matches = sctx.policies.filter((p) => String(p.id) === String(token).trim() || String(p.name).toLowerCase() === t);
    if (matches.length === 0) throw new ActionError(`SLA policy "${token}" does not exist (or is inactive) in this tenant`, 'POLICY_NOT_FOUND');
    if (matches.length > 1) throw new ActionError(`SLA policy name "${token}" is ambiguous; use the policy id`, 'INVALID_CONFIG');
    const policy = matches[0];
    if (!selected || selected.id !== policy.id) {
      throw new ActionError(
        `SLA policy "${policy.name}" does not apply to a ${ticket.priority || '?'} / ${ticket.category || 'general'} ticket: the SLA service selects policies by priority and category` +
        `${selected ? ` and would use "${selected.name}"` : ''}. Change the ticket (priority/category) first, or adjust the policy scope.`,
        'POLICY_NOT_APPLICABLE'
      );
    }
    return policy;
  }

  function evaluateSla(policy, sctx, ticket, history) {
    const calendar = slaEngine.calendarForPolicy(policy, { holidays: sctx.holidays, tenantTimezone: sctx.timezone });
    return slaEngine.evaluateTicketSla({ ticket, policy, calendar, history, firstStaffCommentAt: null, now: Date.now() });
  }

  async function set_sla(cfg, ctx) {
    const tenantId = tenantOf(ctx);
    const ticketId = ticketIdOf(ctx);

    if (ctx.dryRun) {
      const ticket = { status: 'open', created_at: new Date(), ...ctx.ticket };
      const sctx = await slaContext(db, tenantId);
      const policy = chooseSlaPolicy(sctx, cfg, ticket);
      const r = evaluateSla(policy, sctx, ticket, []);
      const due = r.resolutionDueAt ? new Date(r.resolutionDueAt) : null;
      ctx.ticket = { ...(ctx.ticket || {}), sla_policy_id: policy.id, sla_due_at: due };
      return dry(`would apply SLA policy "${policy.name}"${due ? ` (resolution due ${due.toISOString()})` : ''}`, { policyId: policy.id, policy: policy.name, resolutionDueAt: due?.toISOString() ?? null });
    }

    const out = await withTx(async (client) => {
      const cur = await client.query(
        `SELECT id, status::text AS status, priority::text AS priority, category, created_at, updated_at, resolved_at, sla_policy_id, sla_due_at
           FROM tickets WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [ticketId, tenantId]
      );
      if (cur.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
      const ticket = cur.rows[0];
      const sctx = await slaContext(client, tenantId);
      const policy = chooseSlaPolicy(sctx, cfg, ticket);
      const hist = await client.query('SELECT from_status, to_status, changed_at FROM ticket_status_history WHERE ticket_id = $1 ORDER BY changed_at, id', [ticketId]).catch(() => ({ rows: [] }));
      const r = evaluateSla(policy, sctx, ticket, hist.rows);
      const ts = (v) => (v == null ? null : new Date(v));
      await client.query(
        `UPDATE tickets SET sla_policy_id = $3, sla_due_at = $4, sla_due_date = $4, sla_first_response_due_at = $5, sla_paused = $6,
                sla_calendar = $7
          WHERE id = $1 AND tenant_id = $2`,
        [ticketId, tenantId, policy.id, ts(r.resolutionDueAt), ts(r.firstResponseDueAt), r.paused, policy.business_hours_only ? 'business_hours' : 'calendar_hours']
      );
      await recordActivity(client, ctx, ticketId, 'sla_policy_set', {
        policyId: policy.id, policy: policy.name, previousPolicyId: ticket.sla_policy_id || null, previousDueAt: asTime(ticket.sla_due_at) || null,
        resolutionDueAt: ts(r.resolutionDueAt)?.toISOString() ?? null, firstResponseDueAt: ts(r.firstResponseDueAt)?.toISOString() ?? null
      });
      return { policy, r, previous: ticket.sla_policy_id };
    });
    const due = out.r.resolutionDueAt ? new Date(out.r.resolutionDueAt) : null;
    ctx.ticket = { ...(ctx.ticket || {}), sla_policy_id: out.policy.id, sla_due_at: due };
    return {
      data: { ticketId, policyId: out.policy.id, policy: out.policy.name, resolutionDueAt: due?.toISOString() ?? null, firstResponseDueAt: out.r.firstResponseDueAt ? new Date(out.r.firstResponseDueAt).toISOString() : null, alreadyApplied: out.previous === out.policy.id },
      message: `SLA policy "${out.policy.name}" applied${due ? `; resolution due ${due.toISOString()}` : ''}`
    };
  }

  // ------------------------------------------------------------------ waiting

  async function schedule_task(cfg, ctx) {
    const raw = pick(cfg, 'runAt', 'at', 'when', 'dateTime', 'datetime');
    let at;
    if (raw !== undefined) {
      try { at = resolveRunAt(raw); } catch (e) { throw new ActionError(e instanceof ScheduleError ? e.message : `Invalid date/time "${raw}"`, 'INVALID_CONFIG'); }
    } else {
      const ms = parseDurationMs({ duration: cfg.duration, unit: cfg.unit, value: cfg.delay ?? cfg.value, defaultUnit: cfg.unit ? undefined : 'minutes' });
      if (ms === null || !(ms >= 0)) throw new ActionError('Schedule needs a date/time (runAt) or a delay', 'INVALID_CONFIG');
      at = Date.now() + ms;
    }
    if (at - Date.now() > MAX_WAIT_MS) throw new ActionError('Scheduling more than a year ahead is not supported', 'DELAY_TOO_LONG');
    const resumeAt = Math.max(at, Date.now());
    if (ctx.dryRun) return dry(`would pause the execution until ${new Date(resumeAt).toISOString()}`, { wouldResumeAt: new Date(resumeAt).toISOString() });
    if (!deps.durable) throw new ActionError('Scheduling needs the durable scheduler, which is not enabled', 'SCHEDULER_UNAVAILABLE');
    return pausedResult('schedule_task', resumeAt, { message: `Scheduled: continues at ${new Date(resumeAt).toISOString()}` });
  }

  // ------------------------------------------------------------------ approvals

  async function approval_request(cfg, ctx) {
    const tenantId = tenantOf(ctx);
    const tokens = splitList(pick(cfg, 'approvers', 'approver', 'approverIds', 'to'));
    const roleToken = pick(cfg, 'approverRole');
    const approverRole = roleToken === undefined ? (tokens.length ? null : 'tenant_admin') : String(roleToken);
    if (approverRole !== null && approverRole !== 'tenant_admin') throw new ActionError('Approver role must be "tenant_admin" (or list specific approvers)', 'INVALID_CONFIG');

    const approvers = [];
    for (const t of tokens) {
      const u = await resolveUserToken(ctx, t);
      if (!u) throw new ActionError(`Approver "${t}" is not an active member of this tenant`, 'ASSIGNEE_NOT_FOUND');
      if (!approvers.some((a) => a.id === u.id)) approvers.push(u);
    }
    if (approverRole === 'tenant_admin') {
      const admins = await db.query(
        `SELECT u.id, u.email, u.name FROM users u JOIN tenant_memberships m ON m.user_id = u.id
          WHERE m.tenant_id = $1 AND m.role::text IN ('tenant_admin') AND COALESCE(m.is_active, true) AND COALESCE(u.is_active, true) LIMIT 20`,
        [tenantId]
      );
      for (const a of admins.rows) if (!approvers.some((x) => x.id === a.id)) approvers.push(a);
    }
    if (approvers.length === 0) throw new ActionError('No eligible approver found in this tenant', 'ASSIGNEE_NOT_FOUND');

    const message = String(pick(cfg, 'message', 'details', 'description') ?? '').trim().slice(0, 2000);
    const title = String(pick(cfg, 'title', 'subject') ?? (ctx.ticket?.title ? `Approval needed: ${ctx.ticket.title}` : 'Approval needed')).trim().slice(0, 255);
    const timeoutHours = pick(cfg, 'timeoutHours', 'timeout');
    let expiresAt = null;
    if (timeoutHours !== undefined) {
      const h2 = Number(timeoutHours);
      if (!Number.isFinite(h2) || h2 <= 0 || h2 > 24 * 90) throw new ActionError('Approval timeout must be between 1 and 2160 hours', 'INVALID_CONFIG');
      expiresAt = new Date(Date.now() + h2 * 3_600_000);
    }
    const onTimeout = String(pick(cfg, 'onTimeout') || 'reject');
    const onReject = String(pick(cfg, 'onReject') || 'stop');
    if (!['reject', 'approve', 'fail'].includes(onTimeout)) throw new ActionError('onTimeout must be reject, approve or fail', 'INVALID_CONFIG');
    if (!['stop', 'continue', 'fail'].includes(onReject)) throw new ActionError('onReject must be stop, continue or fail', 'INVALID_CONFIG');

    if (ctx.dryRun) {
      const decision = ctx.dryRunOptions?.approvalDecision === 'rejected' ? 'rejected' : 'approved';
      const rejected = decision === 'rejected';
      return {
        ...dry(`would ask ${approvers.length} approver(s) for approval; the test assumes "${decision}"`, {
          approvers: approvers.map((a) => ({ id: a.id, name: a.name })), decision, assumedDecision: decision, onReject, expiresAt: expiresAt?.toISOString() ?? null,
          ...(rejected && onReject === 'stop' ? { stopBranch: true } : {})
        })
      };
    }
    if (!ctx.executionId) throw new ActionError('Approvals need a persisted execution', 'INVALID_CONFIG');
    if (!deps.durable) throw new ActionError('Approvals need the durable scheduler, which is not enabled', 'SCHEDULER_UNAVAILABLE');

    const approval = await withTx(async (client) => {
      const ins = await client.query(
        `INSERT INTO workflow_approvals
           (tenant_id, execution_id, workflow_id, node_id, ticket_id, title, message, approver_ids, approver_role, expires_at, on_timeout, on_reject, requested_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [tenantId, ctx.executionId, ctx.workflowId, ctx.nodeId, ctx.ticket?.id || null, title, message || null, approvers.map((a) => a.id), approverRole, expiresAt, onTimeout, onReject, ctx.actorUserId || null]
      );
      if (ctx.ticket?.id) {
        await recordActivity(client, ctx, ctx.ticket.id, 'approval_requested', { approvalId: ins.rows[0].id, approvers: approvers.map((a) => a.id), title, expiresAt: expiresAt?.toISOString() ?? null });
      }
      return ins.rows[0];
    });
    const notification = await notifyUsers(ctx, approvers.map((a) => a.id), {
      title: `Approval needed: ${title.replace(/^Approval needed:\s*/i, '')}`,
      message: message || 'A workflow is waiting for your decision.'
    });
    return pausedResult('approval', expiresAt ? expiresAt.getTime() : null, {
      pause: { approvalId: approval.id },
      data: { approvalId: approval.id, approvers: approvers.map((a) => a.id), notification, expiresAt: expiresAt?.toISOString() ?? null },
      message: `Waiting for approval from ${approvers.length} approver(s)`
    });
  }

  /**
   * Turn a due workflow_waits row into the node result the paused node gets when the execution resumes.
   * `wait` is the row ({wait_type, payload, resume_at, tenant_id}); returns {success, data, message[, stopBranch]}.
   */
  async function resolveWait(wait, ctx) {
    const type = wait.wait_type;
    if (type === 'delay' || type === 'schedule_task') {
      return { success: true, data: { resumed: true, waitedUntil: asTime(wait.resume_at) }, message: type === 'delay' ? 'Wait finished' : 'Scheduled time reached' };
    }
    if (type === 'time_condition') {
      return { success: true, data: { conditionMet: true, resumed: true, waitedUntil: asTime(wait.resume_at) }, message: 'Time condition met after waiting' };
    }
    if (type === 'approval') {
      const approvalId = wait.payload?.approvalId;
      const res = await db.query('SELECT * FROM workflow_approvals WHERE id = $1 AND tenant_id = $2', [approvalId, wait.tenant_id]);
      let a = res.rows[0];
      if (!a) throw new ActionError('Approval record not found', 'APPROVAL_NOT_FOUND');
      let timedOut = false;
      if (a.status === 'pending') {
        const exp = await db.query(
          "UPDATE workflow_approvals SET status = 'expired', decided_at = NOW(), updated_at = NOW() WHERE id = $1 AND tenant_id = $2 AND status = 'pending' RETURNING *",
          [approvalId, wait.tenant_id]
        );
        a = exp.rows[0] || a;
        timedOut = true;
        if (a.ticket_id) {
          await db.query(
            `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
             SELECT t.id, NULL, 'approval_expired', $3, NOW() FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2`,
            [a.ticket_id, wait.tenant_id, JSON.stringify({ source: 'workflow', approvalId, executionId: a.execution_id })]
          );
        }
      }
      let decision = a.status === 'approved' ? 'approved' : 'rejected';
      if (timedOut) {
        if (a.on_timeout === 'fail') return { success: false, data: { approvalId, decision: 'expired' }, message: 'Approval timed out', error: 'Approval timed out' };
        decision = a.on_timeout === 'approve' ? 'approved' : 'rejected';
      }
      const data = { approvalId, decision, decidedBy: a.decided_by || null, comment: a.decision_comment || null, timedOut };
      if (decision === 'rejected') {
        if (a.on_reject === 'fail') return { success: false, data, message: 'Approval rejected', error: timedOut ? 'Approval timed out and was rejected' : 'Approval rejected' };
        if (a.on_reject === 'stop') data.stopBranch = true;
      }
      return { success: true, data, message: `${timedOut ? 'Approval timed out: ' : 'Approval '}${decision}` };
    }
    throw new ActionError(`Unknown wait type "${type}"`, 'INVALID_CONFIG');
  }

  // ------------------------------------------------------------------ knowledge base

  async function kb_search(cfg, ctx) {
    const tenantId = tenantOf(ctx);
    const query = String(pick(cfg, 'query', 'q', 'search', 'text') ?? ctx.ticket?.title ?? '').trim();
    if (query.length < 2) throw new ActionError('Knowledge-base search needs a query of at least 2 characters', 'INVALID_CONFIG');
    const limit = Math.min(Math.max(parseInt(pick(cfg, 'limit', 'maxResults') ?? 3, 10) || 3, 1), 10);
    // any significant word may match (ticket titles are sentences; requiring all of them would find nothing)
    const words = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3))].slice(0, 8);
    const anyWord = words.length > 0 ? words.join(' or ') : query;
    let res;
    try {
      res = await db.query(
        `SELECT a.id, a.title, a.summary,
                ts_rank(to_tsvector('english', a.title || ' ' || a.content), websearch_to_tsquery('english', $2)) AS relevance
           FROM kb_articles a
          WHERE a.tenant_id = $1 AND a.status = 'published'
            AND (to_tsvector('english', a.title || ' ' || a.content) @@ websearch_to_tsquery('english', $2)
                 OR a.title ILIKE $3 OR a.content ILIKE $3 OR $4 = ANY(a.tags))
          ORDER BY relevance DESC, a.helpful_count DESC, a.view_count DESC
          LIMIT $5`,
        [tenantId, anyWord, `%${query.replace(/[%_\\]/g, '\\$&')}%`, query, limit]
      );
    } catch (e) {
      if (e.code === '42P01') throw new ActionError('The knowledge base is not set up for this deployment (kb_articles table is missing; start knowledge-base-service once)', 'KB_UNAVAILABLE');
      throw e;
    }
    const articles = res.rows.map((r) => ({ id: r.id, title: r.title, summary: r.summary || null }));
    if (articles.length === 0) {
      if (truthy(cfg.failIfNone, false)) throw new ActionError(`No published knowledge-base article matches "${query}"`, 'KB_NO_RESULTS');
      return { data: { query, count: 0, articles, attached: false }, message: `No knowledge-base article matches "${query}"` };
    }
    const attach = truthy(cfg.attach ?? cfg.addComment, true);
    let attached = false;
    if (attach) {
      const lines = articles.map((a, i) => `${i + 1}. ${a.title}${a.summary ? ` - ${String(a.summary).slice(0, 160)}` : ''} (/knowledge-base, article ${a.id})`);
      const text = `Suggested knowledge-base articles for "${query.slice(0, 80)}":\n${lines.join('\n')}`;
      await executors.add_comment({ comment: text, commentType: 'internal' }, ctx);
      attached = true;
    }
    return { data: { query, count: articles.length, articles, attached }, message: `${articles.length} article(s) found${attached ? ' and attached as an internal comment' : ''}${ctx.dryRun && attach ? ' (test run: comment not added)' : ''}` };
  }

  // ------------------------------------------------------------------ CMDB

  async function cmdb_link(cfg, ctx) {
    const tenantId = tenantOf(ctx);
    const ticketId = ticketIdOf(ctx);
    const token = String(pick(cfg, 'ciId', 'configurationItemId', 'ci', 'ciName', 'name') ?? '').trim();
    if (!token) throw new ActionError('No configuration item configured (id or exact name)', 'INVALID_CONFIG');
    const linkType = String(pick(cfg, 'linkType') || 'affected').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!CI_LINK_TYPES.includes(linkType)) throw new ActionError(`Unknown link type "${linkType}" (use ${CI_LINK_TYPES.join(', ')})`, 'INVALID_CONFIG');

    const ci = await db.query(
      'SELECT id, name, type FROM configuration_items WHERE tenant_id = $1 AND (id::text = $2 OR LOWER(name) = LOWER($2)) LIMIT 2',
      [tenantId, token]
    );
    if (ci.rows.length === 0) throw new ActionError(`Configuration item "${token}" does not exist in this tenant (matched by id or exact name)`, 'CI_NOT_FOUND');
    if (ci.rows.length > 1) throw new ActionError(`Configuration item name "${token}" is ambiguous; use the id`, 'INVALID_CONFIG');
    const item = ci.rows[0];

    if (ctx.dryRun) return dry(`would link configuration item "${item.name}" to the ticket (${linkType})`, { ticketId, ciId: item.id, ci: item.name, linkType });

    const out = await withTx(async (client) => {
      const t = await client.query('SELECT id FROM tickets WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [ticketId, tenantId]);
      if (t.rows.length === 0) throw new ActionError('Ticket not found in this tenant', 'TICKET_NOT_FOUND');
      const existing = await client.query('SELECT id FROM ticket_ci_links WHERE ticket_id = $1 AND configuration_item_id = $2', [ticketId, item.id]);
      if (existing.rows.length > 0) return { alreadyLinked: true };
      await client.query(
        'INSERT INTO ticket_ci_links (ticket_id, configuration_item_id, link_type, linked_by) VALUES ($1, $2, $3, $4)',
        [ticketId, item.id, linkType, ctx.actorUserId || null]
      );
      await recordActivity(client, ctx, ticketId, 'ci_linked', { description: `Linked configuration item: ${item.name}`, configuration_item_id: item.id, linkType });
      return { alreadyLinked: false };
    });
    return { data: { ticketId, ciId: item.id, ci: item.name, linkType, alreadyLinked: out.alreadyLinked }, message: out.alreadyLinked ? `"${item.name}" was already linked` : `Linked configuration item "${item.name}"` };
  }

  // ------------------------------------------------------------------ SMS

  async function send_sms(cfg, ctx) {
    const numbers = splitList(pick(cfg, 'to', 'recipients', 'recipient', 'phone', 'phones'));
    if (numbers.length === 0) throw new ActionError('No SMS recipients configured (phone numbers in international format, e.g. +15551234567)', 'INVALID_CONFIG');
    if (numbers.length > MAX_SMS_RECIPIENTS) throw new ActionError(`At most ${MAX_SMS_RECIPIENTS} SMS recipients per action`, 'INVALID_CONFIG');
    for (const n of numbers) if (!E164_RE.test(n)) throw new ActionError(`"${n}" is not an international phone number like +15551234567`, 'INVALID_CONFIG');
    const message = String(pick(cfg, 'message', 'body', 'text', 'details') ?? '').trim();
    if (!message) throw new ActionError('SMS message is empty', 'INVALID_CONFIG');
    if (message.length > 1500) throw new ActionError('SMS message is too long (max 1500 characters)', 'INVALID_CONFIG');
    if (ctx.dryRun) return dry(`would send an SMS to ${numbers.length} number(s)`, { recipients: numbers.length, message });
    if (!deps.integrations?.sendSms) throw new ActionError('SMS delivery is not configured (integration-engine client missing)', 'NO_SMS');
    const sent = [];
    const failed = [];
    for (const to of numbers) {
      try { await deps.integrations.sendSms({ tenantId: tenantOf(ctx), to, message }); sent.push(to); }
      catch (e) { failed.push({ to, error: e.message }); }
    }
    if (sent.length === 0) throw new ActionError(`SMS not delivered: ${failed.map((f) => f.error).join('; ')}`, 'SMS_FAILED');
    return { data: { sent: sent.length, failed }, message: `SMS sent to ${sent.length} number(s)${failed.length ? `, ${failed.length} failed` : ''}` };
  }

  return {
    executors: {
      escalate,
      create_ticket,
      create_subtask,
      assign_team,
      round_robin: (cfg, ctx) => assignByStrategy(cfg, ctx, 'round_robin'),
      least_busy: (cfg, ctx) => assignByStrategy(cfg, ctx, 'least_busy'),
      skill_based: (cfg, ctx) => assignByStrategy(cfg, ctx, 'skill_based'),
      set_sla,
      schedule_task,
      approval_request,
      kb_search,
      cmdb_link,
      send_sms
    },
    assignByStrategy,
    resolveWait
  };
}
