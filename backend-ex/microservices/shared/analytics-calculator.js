// Analytics Calculation Service
// Handles the actual computation of analytics metrics
import { createDatabasePool } from './database.js';
import { getCoreMetrics, resolveRange } from '../../shared/ticket-metrics.js';

class AnalyticsCalculatorService {
  constructor() {
    this.db = createDatabasePool();
  }

  // Helper function to get date range (same period parsing as the core metrics module; "all" has no start)
  getDateRange(period) {
    return resolveRange(period).since || new Date(0);
  }

  // Dashboard KPIs. Every number comes from the shared core metrics (backend-ex/shared/ticket-metrics.js) so Analytics,
  // the Dashboard, Reports, the Operations center and SLA management agree for the same period. The cohort is every
  // ticket created in the period; resolution time is resolved_at - created_at; SLA compliance is read from sla_metrics.
  async calculateDashboardMetrics(tenantId, period) {
    try {
      const core = await getCoreMetrics(this.db, tenantId, period);
      const active = await this.db.query(
        `SELECT COUNT(DISTINCT created_by)::int AS n FROM tickets
          WHERE tenant_id = $1 AND status::text <> 'deleted' AND ($2::timestamptz IS NULL OR created_at >= $2)`,
        [tenantId, core.since]
      );
      const round = (v) => (v == null ? 0 : Math.round(v));

      return {
        totalTickets: core.tickets.created,
        resolvedTickets: core.tickets.resolved,
        openTickets: core.tickets.openInPeriod,
        openNow: core.tickets.openNow,
        resolutionRate: round(core.tickets.resolutionRate),
        avgResolutionTime: core.resolution.avgHours ?? 0,
        medianResolutionTime: core.resolution.medianHours ?? 0,
        avgFirstResponseHours: core.firstResponse.avgHours,
        slaCompliance: round(core.sla.resolutionCompliance),
        firstResponseCompliance: round(core.sla.firstResponseCompliance),
        csatPercent: core.csat.total > 0 ? round(core.csat.percent) : null,
        csatResponses: core.csat.total,
        activeUsers: active.rows[0].n,
        period,
        periodLabel: core.label,
        lastUpdated: new Date().toISOString()
      };
    } catch (error) {
      console.error('❌ Calculator: Dashboard metrics error:', error);
      throw error;
    }
  }

  // Calculate trend data - Optimized for millions of records
  async calculateTrendData(tenantId, period) {
    try {
      const startDate = this.getDateRange(period);
      
      // Optimized single query with proper indexes
      const query = `
        SELECT 
          to_char(DATE(created_at), 'YYYY-MM-DD') as date,
          COUNT(*) as created,
          COUNT(CASE WHEN status IN ('resolved', 'closed') THEN 1 END) as resolved,
          COUNT(CASE WHEN status IN ('open', 'in_progress', 'waiting') THEN 1 END) as open,
          COUNT(CASE WHEN priority = 'critical' THEN 1 END) as urgent
        FROM tickets 
        WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2
        GROUP BY DATE(created_at)
        ORDER BY DATE(created_at) ASC
        LIMIT 400
      `;

      const result = await this.db.query(query, [tenantId, startDate]);
      
      const trends = result.rows.map(row => ({
        date: row.date,
        created: parseInt(row.created) || 0,
        resolved: parseInt(row.resolved) || 0,
        open: parseInt(row.open) || 0,
        urgent: parseInt(row.urgent) || 0
      }));

      return {
        trends,
        period,
        totalDataPoints: trends.length
      };
    } catch (error) {
      console.error('❌ Calculator: Trend data error:', error);
      throw error;
    }
  }

  // Calculate ticket analytics
  async calculateTicketAnalytics(tenantId, period) {
    try {
      const startDate = this.getDateRange(period);
      
      const queries = {
        priority: `
          SELECT priority, COUNT(*) as count
          FROM tickets 
          WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2
          GROUP BY priority
          ORDER BY count DESC
        `,
        status: `
          SELECT status, COUNT(*) as count
          FROM tickets 
          WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2
          GROUP BY status
          ORDER BY count DESC
        `,
        category: `
          SELECT category, COUNT(*) as count
          FROM tickets 
          WHERE tenant_id = $1 AND status::text <> 'deleted' AND created_at >= $2 AND category IS NOT NULL
          GROUP BY category
          ORDER BY count DESC
          LIMIT 10
        `,
        resolutionTime: `
          SELECT 
            priority,
            AVG(EXTRACT(EPOCH FROM (resolved_at - created_at))/3600) as avg_hours,
            COUNT(*) as count
          FROM tickets 
          WHERE tenant_id = $1 AND created_at >= $2 AND status IN ('resolved', 'closed')
            AND resolved_at IS NOT NULL AND resolved_at >= created_at
          GROUP BY priority
          ORDER BY priority
        `
      };

      const [priorityResult, statusResult, categoryResult, resolutionResult] = await Promise.all([
        this.db.query(queries.priority, [tenantId, startDate]),
        this.db.query(queries.status, [tenantId, startDate]),
        this.db.query(queries.category, [tenantId, startDate]),
        this.db.query(queries.resolutionTime, [tenantId, startDate])
      ]);

      return {
        priorityDistribution: priorityResult.rows.map(row => ({
          priority: row.priority,
          count: parseInt(row.count) || 0
        })),
        statusDistribution: statusResult.rows.map(row => ({
          status: row.status,
          count: parseInt(row.count) || 0
        })),
        categoryDistribution: categoryResult.rows.map(row => ({
          category: row.category || 'Uncategorized',
          count: parseInt(row.count) || 0
        })),
        resolutionTimeByPriority: resolutionResult.rows.map(row => ({
          priority: row.priority,
          avgHours: Math.round((parseFloat(row.avg_hours) || 0) * 10) / 10,
          count: parseInt(row.count) || 0
        })),
        period
      };
    } catch (error) {
      console.error('❌ Calculator: Ticket analytics error:', error);
      throw error;
    }
  }

  // Calculate SLA metrics - Fixed for actual schema
  async calculateSLAMetrics(tenantId, period) {
    try {
      const startDate = this.getDateRange(period);
      
      const queries = {
        byPriority: `
          SELECT
            COALESCE(t.priority::text, 'unknown') AS priority,
            COUNT(*) as total,
            COUNT(*) FILTER (WHERE sm.resolution_time_breached = false) as met,
            COUNT(*) FILTER (WHERE sm.resolution_time_breached = true) as breached,
            COUNT(*) FILTER (WHERE sm.first_response_breached = false) as first_response_met
          FROM tickets t
          JOIN sla_metrics sm ON sm.ticket_id = t.id
          WHERE t.tenant_id = $1 AND t.status::text <> 'deleted' AND t.created_at >= $2
          GROUP BY COALESCE(t.priority::text, 'unknown')
        `,
        trends: `
          SELECT
            to_char(DATE(t.created_at), 'YYYY-MM-DD') as date,
            COUNT(*) as total,
            COUNT(*) FILTER (WHERE sm.resolution_time_breached = false) as met,
            COUNT(*) FILTER (WHERE sm.resolution_time_breached = true) as breached
          FROM tickets t
          JOIN sla_metrics sm ON sm.ticket_id = t.id
          WHERE t.tenant_id = $1 AND t.status::text <> 'deleted' AND t.created_at >= $2
          GROUP BY DATE(t.created_at)
          ORDER BY DATE(t.created_at) ASC
          LIMIT 400
        `
      };

      const [priorityResult, trendsResult] = await Promise.all([
        this.db.query(queries.byPriority, [tenantId, startDate]),
        this.db.query(queries.trends, [tenantId, startDate])
      ]);

      const complianceByPriority = priorityResult.rows.map(row => {
        const total = parseInt(row.total) || 0;
        const met = parseInt(row.met) || 0;
        const breached = parseInt(row.breached) || 0;
        const compliance = total > 0 ? Math.round((met / total) * 100) : 0;
        
        return {
          priority: row.priority,
          total,
          met,
          breached,
          compliance,
          firstResponseCompliance: total > 0 ? Math.round(((parseInt(row.first_response_met) || 0) / total) * 100) : 0
        };
      });

      const trends = trendsResult.rows.map(row => {
        const total = parseInt(row.total) || 0;
        const met = parseInt(row.met) || 0;
        const breached = parseInt(row.breached) || 0;
        const compliance = total > 0 ? Math.round((met / total) * 100) : 0;
        
        return {
          date: row.date,
          total,
          met,
          breached,
          compliance
        };
      });

      return {
        complianceByPriority,
        trends,
        period
      };
    } catch (error) {
      console.error('❌ Calculator: SLA metrics error:', error);
      throw error;
    }
  }

  // Calculate user productivity
  async calculateUserProductivity(tenantId, period) {
    try {
      const startDate = this.getDateRange(period);
      
      const query = `
        SELECT 
          t.assigned_to as user_id,
          u.name as user_name,
          u.email as user_email,
          COUNT(*) as tickets_handled,
          COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END) as tickets_resolved,
          AVG(CASE WHEN t.status IN ('resolved', 'closed') AND t.resolved_at >= t.created_at
            THEN EXTRACT(EPOCH FROM (t.resolved_at - t.created_at))/3600 
            END) as avg_resolution_hours,
          COUNT(sm.id) FILTER (WHERE sm.resolution_time_breached = false) as sla_met,
          COUNT(sm.id) as sla_total
        FROM tickets t
        LEFT JOIN users u ON t.assigned_to = u.id
        LEFT JOIN sla_metrics sm ON sm.ticket_id::text = t.id::text AND sm.tenant_id = t.tenant_id
        WHERE t.tenant_id = $1 AND t.status::text <> 'deleted' AND t.created_at >= $2 AND t.assigned_to IS NOT NULL
        GROUP BY t.assigned_to, u.name, u.email
        HAVING COUNT(*) > 0
        ORDER BY tickets_handled DESC
      `;

      const result = await this.db.query(query, [tenantId, startDate]);
      
      const users = result.rows.map(row => {
        const ticketsHandled = parseInt(row.tickets_handled) || 0;
        const ticketsResolved = parseInt(row.tickets_resolved) || 0;
        const resolutionRate = ticketsHandled > 0 ? Math.round((ticketsResolved / ticketsHandled) * 100) : 0;
        const slaMet = parseInt(row.sla_met) || 0;
        const slaTotal = parseInt(row.sla_total) || 0;
        const slaCompliance = slaTotal > 0 ? Math.round((slaMet / slaTotal) * 100) : 0;
        
        return {
          userId: row.user_id,
          userName: row.user_name || 'Unknown User',
          userEmail: row.user_email || '',
          ticketsHandled,
          ticketsResolved,
          resolutionRate,
          avgResolutionHours: Math.round((parseFloat(row.avg_resolution_hours) || 0) * 10) / 10,
          slaCompliance,
          slaMet,
          slaTotal
        };
      });

      return {
        users,
        period,
        totalUsers: users.length
      };
    } catch (error) {
      console.error('❌ Calculator: User productivity error:', error);
      throw error;
    }
  }

  // Calculate agent performance metrics - Fixed for actual schema
  async calculateAgentPerformance(tenantId, period) {
    try {
      const startDate = this.getDateRange(period);
      
      // Single optimized query for all agent metrics
      const query = `
        WITH agent_metrics AS (
          SELECT 
            assigned_to as agent_id,
            COUNT(*) as total_tickets,
            COUNT(CASE WHEN status IN ('resolved', 'closed') THEN 1 END) as resolved_tickets,
            COUNT(CASE WHEN status = 'open' THEN 1 END) as open_tickets,
            COUNT(CASE WHEN status = 'in_progress' THEN 1 END) as active_tickets,
            COUNT(CASE WHEN status = 'waiting' THEN 1 END) as waiting_tickets,
            AVG(CASE 
              WHEN status IN ('resolved', 'closed') 
              AND resolved_at >= created_at THEN EXTRACT(EPOCH FROM (resolved_at - created_at))/3600 
            END) as avg_resolution_hours,
            COUNT(CASE WHEN priority = 'critical' THEN 1 END) as critical_tickets,
            COUNT(CASE WHEN priority = 'high' THEN 1 END) as high_tickets,
            COUNT(CASE WHEN priority = 'medium' THEN 1 END) as medium_tickets,
            COUNT(CASE WHEN priority = 'low' THEN 1 END) as low_tickets,
            COUNT(CASE 
              WHEN status IN ('resolved', 'closed') AND (
                (priority = '{pr}' AND resolved_at <= (created_at + INTERVAL '4 hours')) OR
                (priority = '{pr}' AND resolved_at <= (created_at + INTERVAL '8 hours')) OR
                (priority = '{pr}' AND resolved_at <= (created_at + INTERVAL '24 hours')) OR
                (priority = '{pr}' AND resolved_at <= (created_at + INTERVAL '72 hours'))
              ) THEN 1 
            END) as sla_met_tickets
          FROM tickets 
          WHERE tenant_id = $1 
            AND created_at >= $2 
            AND assigned_to IS NOT NULL
          GROUP BY assigned_to
        )
        SELECT 
          agent_id,
          total_tickets,
          resolved_tickets,
          open_tickets,
          active_tickets,
          waiting_tickets,
          COALESCE(ROUND(avg_resolution_hours::numeric, 1), 0) as avg_resolution_hours,
          critical_tickets,
          high_tickets,
          medium_tickets,
          low_tickets,
          sla_met_tickets,
          CASE 
            WHEN resolved_tickets > 0 
            THEN ROUND((sla_met_tickets::numeric / resolved_tickets) * 100) 
            ELSE 0 
          END as sla_compliance_percentage,
          CASE 
            WHEN total_tickets > 0 
            THEN ROUND((resolved_tickets::numeric / total_tickets) * 100) 
            ELSE 0 
          END as resolution_rate_percentage
        FROM agent_metrics
        ORDER BY total_tickets DESC, resolution_rate_percentage DESC
      `;

      const result = await this.db.query(query, [tenantId, startDate]);
      
      const agents = result.rows.map(row => ({
        agentId: row.agent_id,
        totalTickets: parseInt(row.total_tickets) || 0,
        resolvedTickets: parseInt(row.resolved_tickets) || 0,
        openTickets: parseInt(row.open_tickets) || 0,
        activeTickets: parseInt(row.active_tickets) || 0,
        waitingTickets: parseInt(row.waiting_tickets) || 0,
        avgResolutionHours: parseFloat(row.avg_resolution_hours) || 0,
        priorityBreakdown: {
          critical: parseInt(row.critical_tickets) || 0,
          high: parseInt(row.high_tickets) || 0,
          medium: parseInt(row.medium_tickets) || 0,
          low: parseInt(row.low_tickets) || 0
        },
        slaCompliance: parseInt(row.sla_compliance_percentage) || 0,
        resolutionRate: parseInt(row.resolution_rate_percentage) || 0,
        slaMetTickets: parseInt(row.sla_met_tickets) || 0
      }));

      // Calculate team averages
      const totalAgents = agents.length;
      const teamTotals = agents.reduce((acc, agent) => ({
        totalTickets: acc.totalTickets + agent.totalTickets,
        resolvedTickets: acc.resolvedTickets + agent.resolvedTickets,
        avgResolutionHours: acc.avgResolutionHours + agent.avgResolutionHours,
        slaCompliance: acc.slaCompliance + agent.slaCompliance
      }), { totalTickets: 0, resolvedTickets: 0, avgResolutionHours: 0, slaCompliance: 0 });

      const teamAverages = {
        avgTicketsPerAgent: totalAgents > 0 ? Math.round(teamTotals.totalTickets / totalAgents) : 0,
        avgResolutionRate: totalAgents > 0 ? Math.round((teamTotals.resolvedTickets / teamTotals.totalTickets) * 100) || 0 : 0,
        avgResolutionTime: totalAgents > 0 ? Math.round((teamTotals.avgResolutionHours / totalAgents) * 10) / 10 : 0,
        avgSlaCompliance: totalAgents > 0 ? Math.round(teamTotals.slaCompliance / totalAgents) : 0
      };

      return {
        agents,
        teamAverages,
        period,
        totalAgents
      };
    } catch (error) {
      console.error('❌ Calculator: Agent performance error:', error);
      throw error;
    }
  }
}

export const analyticsCalculatorService = new AnalyticsCalculatorService();
export default analyticsCalculatorService;
