/**
 * Approvals requested by the approval_request workflow action.
 * A decision is one transaction: the approval row is decided, the matching workflow_waits row becomes due
 * (resume_at = now, so the poller resumes the execution even if this process dies right after) and the
 * decision is written to ticket_activities. Everything is tenant scoped.
 */

const ADMIN_ROLES = new Set(['tenant_admin', 'admin', 'global_admin']);
const MAX_COMMENT = 1000;

export class ApprovalError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApprovalError';
    this.status = status;
    this.code = code;
  }
}

export function createApprovals({ db }) {
  const isAdmin = (role) => ADMIN_ROLES.has(role);
  const canDecide = (a, userId, role) => a.status === 'pending' && (isAdmin(role) || (Array.isArray(a.approver_ids) && a.approver_ids.includes(userId)));

  const toDto = (r, userId, role) => ({
    id: r.id,
    executionId: r.execution_id,
    workflowId: r.workflow_id,
    workflowName: r.workflow_name || null,
    nodeId: r.node_id,
    ticketId: r.ticket_id || null,
    ticketTitle: r.ticket_title || null,
    title: r.title,
    message: r.message || null,
    status: r.status,
    approverIds: r.approver_ids || [],
    decisionComment: r.decision_comment || null,
    decidedBy: r.decided_by || null,
    decidedByName: r.decided_by_name || null,
    decidedAt: r.decided_at || null,
    expiresAt: r.expires_at || null,
    createdAt: r.created_at,
    canDecide: canDecide(r, userId, role)
  });

  /** status: 'pending' (default) | 'all' | a concrete status. Non admins only see approvals they are an approver of. */
  async function list({ tenantId, userId, role, status = 'pending', limit = 50, offset = 0 }) {
    const params = [tenantId];
    const where = ['a.tenant_id = $1'];
    if (status && status !== 'all') where.push(`a.status = $${params.push(String(status))}`);
    if (!isAdmin(role)) where.push(`$${params.push(userId)}::uuid = ANY(a.approver_ids)`);
    params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100), Math.max(parseInt(offset, 10) || 0, 0));
    const res = await db.query(
      `SELECT a.*, w.name AS workflow_name, t.title AS ticket_title, u.name AS decided_by_name
         FROM workflow_approvals a
         JOIN workflows w ON w.id = a.workflow_id AND w.tenant_id = $1
         LEFT JOIN tickets t ON t.id = a.ticket_id AND t.tenant_id = $1
         LEFT JOIN users u ON u.id = a.decided_by
        WHERE ${where.join(' AND ')}
        ORDER BY (a.status = 'pending') DESC, a.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    return res.rows.map((r) => toDto(r, userId, role));
  }

  async function decide({ tenantId, approvalId, userId, role, decision, comment }) {
    if (!['approved', 'rejected'].includes(decision)) throw new ApprovalError('Decision must be "approved" or "rejected"', 400, 'INVALID_DECISION');
    const text = comment === undefined || comment === null ? null : String(comment).trim().slice(0, MAX_COMMENT) || null;
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT * FROM workflow_approvals WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [approvalId, tenantId]);
      const a = cur.rows[0];
      if (!a) throw new ApprovalError('Approval not found', 404, 'NOT_FOUND');
      if (a.status !== 'pending') throw new ApprovalError(`This approval is already ${a.status}`, 409, 'NOT_PENDING');
      if (!canDecide(a, userId, role)) throw new ApprovalError('You are not an approver for this request', 403, 'FORBIDDEN');

      const upd = await client.query(
        `UPDATE workflow_approvals SET status = $3, decided_by = $4, decision_comment = $5, decided_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND tenant_id = $2 RETURNING *`,
        [approvalId, tenantId, decision, userId, text]
      );
      // make the paused execution resumable right now (the poller picks it up; survives a crash after COMMIT)
      await client.query(
        `UPDATE workflow_waits SET resume_at = NOW(), updated_at = NOW(), payload = payload || $3::jsonb
          WHERE execution_id = $1 AND node_id = $2 AND wait_type = 'approval' AND status = 'waiting'`,
        [a.execution_id, a.node_id, JSON.stringify({ decision, decidedBy: userId })]
      );
      if (a.ticket_id) {
        await client.query(
          `INSERT INTO ticket_activities (ticket_id, user_id, action, details, created_at)
           SELECT t.id, $3, $4, $5, NOW() FROM tickets t WHERE t.id = $1 AND t.tenant_id = $2`,
          [a.ticket_id, tenantId, userId, decision === 'approved' ? 'approval_approved' : 'approval_rejected',
            JSON.stringify({ source: 'workflow', approvalId, workflowId: a.workflow_id, executionId: a.execution_id, comment: text })]
        );
      }
      await client.query('COMMIT');
      return toDto(upd.rows[0], userId, role);
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* connection gone */ }
      throw e;
    } finally {
      client.release();
    }
  }

  return { list, decide, toDto };
}
