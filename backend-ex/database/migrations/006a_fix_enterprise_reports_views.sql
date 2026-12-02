-- ================================================================
-- Migration Fix: 006a_fix_enterprise_reports_views.sql
-- Description: Fix enterprise reports views and functions for actual ticket schema
-- Created: 2025-08-21
-- Dependencies: Requires 006_enterprise_reports_system.sql
-- ================================================================

-- Drop the problematic views first
DROP VIEW IF EXISTS v_ticket_metrics;
DROP VIEW IF EXISTS v_agent_performance;
DROP FUNCTION IF EXISTS get_ticket_trends(UUID, TIMESTAMP WITH TIME ZONE, TIMESTAMP WITH TIME ZONE, VARCHAR);

-- ================================================================
-- CORRECTED VIEWS FOR ACTUAL TICKET SCHEMA
-- ================================================================

-- View for ticket metrics by tenant (using updated_at for resolution time)
CREATE OR REPLACE VIEW v_ticket_metrics AS
SELECT 
    t.tenant_id,
    tn.name as tenant_name,
    COUNT(*) as total_tickets,
    COUNT(CASE WHEN t.status = 'open' THEN 1 END) as open_tickets,
    COUNT(CASE WHEN t.status = 'in_progress' THEN 1 END) as in_progress_tickets,
    COUNT(CASE WHEN t.status = 'resolved' THEN 1 END) as resolved_tickets,
    COUNT(CASE WHEN t.status = 'closed' THEN 1 END) as closed_tickets,
    COUNT(CASE WHEN t.priority = 'critical' THEN 1 END) as critical_tickets,
    COUNT(CASE WHEN t.priority = 'high' THEN 1 END) as high_priority_tickets,
    AVG(CASE 
        WHEN t.status IN ('resolved', 'closed') 
        THEN EXTRACT(EPOCH FROM (COALESCE(t.resolved_at, t.updated_at) - t.created_at))/3600 
        ELSE NULL 
    END) as avg_resolution_hours,
    DATE_TRUNC('day', MAX(t.created_at)) as last_ticket_date
FROM tickets t
JOIN tenants tn ON t.tenant_id = tn.id
GROUP BY t.tenant_id, tn.name;

-- View for agent performance metrics (using updated_at for resolution time)
CREATE OR REPLACE VIEW v_agent_performance AS
SELECT 
    t.tenant_id,
    t.assigned_to as agent_id,
    u.name as agent_name,
    u.email as agent_email,
    COUNT(*) as total_assigned,
    COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END) as resolved_tickets,
    COUNT(CASE WHEN t.status = 'open' THEN 1 END) as open_tickets,
    COUNT(CASE WHEN t.status = 'in_progress' THEN 1 END) as in_progress_tickets,
    AVG(CASE 
        WHEN t.status IN ('resolved', 'closed')
        THEN EXTRACT(EPOCH FROM (COALESCE(t.resolved_at, t.updated_at) - t.created_at))/3600 
        ELSE NULL 
    END) as avg_resolution_hours,
    COUNT(CASE WHEN t.priority = 'critical' THEN 1 END) as critical_tickets_handled,
    ROUND(
        CASE 
            WHEN COUNT(*) > 0 
            THEN (COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END)::NUMERIC / COUNT(*)::NUMERIC) * 100 
            ELSE 0 
        END::NUMERIC, 2
    ) as resolution_rate_percent
FROM tickets t
JOIN users u ON t.assigned_to = u.id
WHERE t.assigned_to IS NOT NULL
GROUP BY t.tenant_id, t.assigned_to, u.name, u.email;

-- ================================================================
-- CORRECTED ANALYTICS FUNCTION
-- ================================================================

-- Function to calculate ticket trends for a specific period (using updated_at for resolution)
CREATE OR REPLACE FUNCTION get_ticket_trends(
    p_tenant_id UUID,
    p_start_date TIMESTAMP WITH TIME ZONE,
    p_end_date TIMESTAMP WITH TIME ZONE,
    p_granularity VARCHAR DEFAULT 'day'
)
RETURNS TABLE (
    period TIMESTAMP WITH TIME ZONE,
    tickets_created INTEGER,
    tickets_resolved INTEGER,
    avg_resolution_hours NUMERIC
) AS $$
DECLARE
    date_trunc_format VARCHAR;
BEGIN
    CASE p_granularity
        WHEN 'hour' THEN date_trunc_format := 'hour';
        WHEN 'week' THEN date_trunc_format := 'week';
        WHEN 'month' THEN date_trunc_format := 'month';
        ELSE date_trunc_format := 'day';
    END CASE;

    RETURN QUERY
    SELECT 
        DATE_TRUNC(date_trunc_format, t.created_at) as period,
        COUNT(*)::INTEGER as tickets_created,
        COUNT(CASE WHEN t.status IN ('resolved', 'closed') THEN 1 END)::INTEGER as tickets_resolved,
        ROUND(AVG((CASE 
            WHEN t.status IN ('resolved', 'closed')
            THEN EXTRACT(EPOCH FROM (COALESCE(t.resolved_at, t.updated_at) - t.created_at))/3600 
            ELSE NULL 
        END)::NUMERIC), 2) as avg_resolution_hours
    FROM tickets t
    WHERE t.tenant_id = p_tenant_id 
        AND t.created_at BETWEEN p_start_date AND p_end_date
    GROUP BY DATE_TRUNC(date_trunc_format, t.created_at)
    ORDER BY period ASC;
END;
$$ LANGUAGE plpgsql;

-- ================================================================
-- ADD COMMENTS FOR CORRECTED VIEWS
-- ================================================================

COMMENT ON VIEW v_ticket_metrics IS 'Aggregated ticket metrics by tenant for reporting (using updated_at for resolution time)';
COMMENT ON VIEW v_agent_performance IS 'Agent performance metrics for productivity analysis (using updated_at for resolution time)';
COMMENT ON FUNCTION get_ticket_trends IS 'Calculate ticket creation and resolution trends using updated_at for resolution time';

-- ================================================================
-- MIGRATION FIX COMPLETE
-- ================================================================
