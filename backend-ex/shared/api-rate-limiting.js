/**
 * Plan-Aware API Rate Limiting Middleware
 * Tracks API calls against monthly quota based on tenant plan
 */

import { Pool } from 'pg';
import jwt from 'jsonwebtoken';
import { createRequire } from 'module';
import { checkUsageLimit, isPlanEnforcementEnabled } from './feature-gating.js';

const require = createRequire(import.meta.url);
const jwtConfig = require('./jwt-config.cjs');

const pool = new Pool(
    process.env.DATABASE_URL
        ? { connectionString: process.env.DATABASE_URL, max: 20 }
        : {
            host: process.env.DB_HOST || 'localhost',
            port: process.env.DB_PORT || 5434,
            database: process.env.DB_NAME || 'flowticket',
            user: process.env.DB_USER || 'flowticket',
            password: process.env.DB_PASSWORD, // no built-in default; set DB_PASSWORD or DATABASE_URL
            max: 20
        }
);

/**
 * The quota is charged to the tenant of a VERIFIED access token. The raw x-tenant-id header
 * is attacker controlled: trusting it let anyone burn another tenant's monthly quota (and
 * flood audit_logs) just by sending that tenant's id. Anonymous / invalid tokens are not
 * counted here - the downstream services reject them anyway.
 */
function verifiedTokenIdentity(req) {
    const header = req.headers?.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
    try {
        return jwtConfig.verifyJwt(jwt, header.slice(7).trim(), jwtConfig.getJwtSecret());
    } catch (e) {
        return null;
    }
}

/**
 * Get first day of next month for reset timestamp
 */
function getNextMonthStart() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + 1, 1).toISOString();
}

/**
 * Middleware to enforce API rate limits based on tenant plan
 * Logs API calls to audit_logs and blocks when monthly quota exceeded
 */
export async function requireApiRateLimit(req, res, next) {
    // Self-hosted default: no plans, no monthly API quota, and no per-request audit row.
    if (!isPlanEnforcementEnabled()) {
        return next();
    }
    try {
        const identity = verifiedTokenIdentity(req);
        const tenantId = identity?.tenantId;
        const userId = identity?.userId;

        if (!tenantId) {
            // Unauthenticated / invalid token: nothing to charge; downstream auth rejects it.
            return next();
        }

        // Platform operators (verified global_admin role) are not metered.
        if (identity.role === 'global_admin') {
            return next();
        }
        
        // Check current API call usage against plan limits
        const usage = await checkUsageLimit(tenantId, 'api_calls');
        
        // Log this API call to audit_logs for tracking
        try {
            // resource_type / resource_id are NOT NULL in audit_logs; the query string is dropped (may carry secrets)
            const loggedPath = String(req.originalUrl || req.path || '').split('?')[0];
            await pool.query(
                `INSERT INTO audit_logs (tenant_id, user_id, action, resource_type, resource_id, details, created_at) 
                 VALUES ($1, $2, 'api_call', 'api', $3, $4, NOW())`,
                [
                    tenantId, 
                    userId || null, // audit_logs.user_id is a UUID column: NULL, never a placeholder string
                    loggedPath.slice(0, 255) || '/',
                    JSON.stringify({
                        method: req.method,
                        path: loggedPath,
                        ip: req.ip,
                        user_agent: req.headers['user-agent']
                    })
                ]
            );
        } catch (logError) {
            console.error('⚠️ Failed to log API call:', logError.message);
            // Don't block request if logging fails
        }
        
        // Check if monthly quota exceeded
        if (!usage.allowed) {
            console.log(`🚫 API quota exceeded for tenant ${tenantId}: ${usage.current}/${usage.limit}`);
            
            // Set rate limit headers (standard practice)
            res.setHeader('X-RateLimit-Limit', usage.limit);
            res.setHeader('X-RateLimit-Remaining', 0);
            res.setHeader('X-RateLimit-Reset', getNextMonthStart());
            res.setHeader('Retry-After', getNextMonthStart());
            
            return res.status(429).json({
                success: false,
                error: 'Monthly API call quota exceeded',
                message: 'You have reached your plan\'s monthly API call limit. Upgrade to continue.',
                current: usage.current,
                limit: usage.limit,
                resets_at: getNextMonthStart(),
                upgrade_required: true,
                upgrade_url: '/settings/billing'
            });
        }
        
        // Add rate limit headers to response (informational)
        res.setHeader('X-RateLimit-Limit', usage.limit === -1 ? 'unlimited' : usage.limit);
        res.setHeader('X-RateLimit-Remaining', usage.remaining === -1 ? 'unlimited' : usage.remaining);
        res.setHeader('X-RateLimit-Reset', getNextMonthStart());
        
        // Log warning if approaching limit (90%+)
        if (usage.percentage >= 90) {
            console.log(`⚠️ Tenant ${tenantId} at ${usage.percentage}% API quota (${usage.current}/${usage.limit})`);
        }
        
        next();
    } catch (error) {
        console.error('❌ API rate limit check error:', error);
        // Fail open in development, fail closed in production
        if (process.env.NODE_ENV === 'production') {
            return res.status(500).json({
                success: false,
                error: 'Rate limit check failed'
            });
        }
        next();
    }
}

/**
 * Get API usage statistics for a tenant
 * Used by dashboard to display current usage
 */
export async function getApiUsageStats(tenantId) {
    try {
        const usage = await checkUsageLimit(tenantId, 'api_calls');
        
        // Get daily breakdown for current month
        const dailyStatsQuery = `
            SELECT 
                DATE(created_at) as date,
                COUNT(*) as calls
            FROM audit_logs
            WHERE tenant_id = $1 
            AND action = 'api_call'
            AND created_at >= date_trunc('month', CURRENT_DATE)
            GROUP BY DATE(created_at)
            ORDER BY date ASC
        `;
        
        const dailyStats = await pool.query(dailyStatsQuery, [tenantId]);
        
        return {
            current: usage.current,
            limit: usage.limit,
            remaining: usage.remaining,
            percentage: usage.percentage,
            unlimited: usage.unlimited,
            resets_at: getNextMonthStart(),
            daily_breakdown: dailyStats.rows
        };
    } catch (error) {
        console.error('Error getting API usage stats:', error);
        throw error;
    }
}

/**
 * Monthly reset is handled automatically by checkUsageLimit()
 * which filters audit_logs by: created_at >= date_trunc('month', CURRENT_DATE)
 * 
 * Optional: Cleanup old audit_logs to save database space
 */
export async function cleanupOldApiLogs(retentionMonths = 12) {
    try {
        const cutoffDate = new Date();
        cutoffDate.setMonth(cutoffDate.getMonth() - retentionMonths);
        
        const result = await pool.query(
            `DELETE FROM audit_logs 
             WHERE action = 'api_call' 
             AND created_at < $1`,
            [cutoffDate]
        );
        
        console.log(`🧹 Cleaned up ${result.rowCount} old API call logs (older than ${retentionMonths} months)`);
        return result.rowCount;
    } catch (error) {
        console.error('Error cleaning up old API logs:', error);
        throw error;
    }
}
