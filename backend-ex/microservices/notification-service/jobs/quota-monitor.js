/**
 * Quota Monitoring & Email Notification Service
 * Runs as CronJob to monitor quota usage and send email alerts
 * - 70% usage warning
 * - Monthly reset notification
 * - Plan upgrade confirmation
 */

import { Pool } from 'pg';
import { getTenantLimits, checkUsageLimit, isPlanEnforcementEnabled } from '../../shared/feature-gating.js';
import EmailService from '../services/emailService.js';

const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5434,
    database: process.env.DB_NAME || 'flowticket',
    user: process.env.DB_USER || 'flowticket',
    password: process.env.DB_PASSWORD || 'flowticket123',
    max: 20
});

/**
 * Email delivery goes through the notification service's EmailService (SendGrid or SMTP).
 * When email is not configured the alert is skipped with a one-line log; message bodies are never logged.
 */
const emailService = new EmailService();
const APP_URL = (process.env.APP_URL || process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL || process.env.EMAIL_FROM || '';

async function sendEmail(to, subject, html, tenantId) {
    // the organization's own email settings when it has some, else the server-wide ones
    const result = await emailService.sendEmail({ to, subject, html, tenantId });
    if (result.success) return;
    if (result.code === 'EMAIL_NOT_CONFIGURED') {
        console.warn(`Quota alert not emailed (email not configured): "${subject}"`);
    } else {
        console.error(`Quota alert email failed: ${result.error}`);
    }
}

/**
 * Monitor quota usage for all tenants
 * Sends alerts at 70%, 80%, 90%, 95% thresholds
 */
export async function monitorQuotaUsage() {
    if (!isPlanEnforcementEnabled()) {
        return; // self-hosted default: no plan quotas to monitor
    }
    console.log('📊 Starting quota monitoring job...');
    
    try {
        // Get all active tenants
        const tenantsResult = await pool.query(
            'SELECT id, name FROM tenants WHERE is_active = true'
        );
        
        let alertsSent = 0;
        
        for (const tenant of tenantsResult.rows) {
            const alerts = await checkTenantQuotas(tenant);
            if (alerts.length > 0) {
                await sendQuotaAlert(tenant, alerts);
                alertsSent++;
            }
        }
        
        console.log(`✅ Quota monitoring complete. ${alertsSent} alert(s) sent.`);
    } catch (error) {
        console.error('❌ Quota monitoring error:', error);
    }
}

/**
 * Check quota usage for a specific tenant
 */
async function checkTenantQuotas(tenant) {
    const alerts = [];
    const limitTypes = ['users', 'tickets', 'storage', 'api_calls'];
    const thresholds = [70, 80, 90, 95]; // Alert thresholds
    
    for (const limitType of limitTypes) {
        const usage = await checkUsageLimit(tenant.id, limitType);
        
        // Skip unlimited plans
        if (usage.unlimited) continue;
        
        // Check if we should send alert
        for (const threshold of thresholds) {
            if (usage.percentage >= threshold && usage.percentage < threshold + 10) {
                // Check if we already sent this alert recently (within 24 hours)
                const recentAlert = await pool.query(
                    `SELECT id FROM quota_alerts 
                     WHERE tenant_id = $1 
                     AND limit_type = $2 
                     AND threshold = $3 
                     AND created_at > NOW() - INTERVAL '24 hours'`,
                    [tenant.id, limitType, threshold]
                );
                
                if (recentAlert.rows.length === 0) {
                    alerts.push({
                        type: limitType,
                        threshold,
                        percentage: usage.percentage,
                        current: usage.current,
                        limit: usage.limit,
                        remaining: usage.remaining
                    });
                    
                    // Record alert sent
                    await pool.query(
                        `INSERT INTO quota_alerts (tenant_id, limit_type, threshold, percentage, created_at)
                         VALUES ($1, $2, $3, $4, NOW())`,
                        [tenant.id, limitType, threshold, usage.percentage]
                    );
                }
            }
        }
    }
    
    return alerts;
}

/**
 * Send quota alert email to tenant admins
 */
async function sendQuotaAlert(tenant, alerts) {
    // Get tenant admins
    const adminsResult = await pool.query(
        `SELECT u.email, u.name 
         FROM users u
         JOIN tenant_memberships tm ON u.id = tm.user_id
         WHERE tm.tenant_id = $1 
         AND tm.role IN ('global_admin', 'tenant_admin')`,
        [tenant.id]
    );
    
    if (adminsResult.rows.length === 0) {
        console.log(`⚠️ No admins found for tenant ${tenant.id}`);
        return;
    }
    
    const criticalAlerts = alerts.filter(a => a.threshold >= 90);
    const warningAlerts = alerts.filter(a => a.threshold < 90);
    
    const subject = criticalAlerts.length > 0 
        ? `🚨 CRITICAL: Quota Limits Approaching for ${tenant.name}`
        : `⚠️ Quota Usage Alert for ${tenant.name}`;
    
    const html = generateQuotaAlertEmail(tenant, criticalAlerts, warningAlerts);
    
    // Send to all admins
    for (const admin of adminsResult.rows) {
        await sendEmail(admin.email, subject, html, tenant.id);
    }
}

/**
 * Generate HTML email for quota alerts
 */
function generateQuotaAlertEmail(tenant, criticalAlerts, warningAlerts) {
    function formatLimitType(type) {
        const names = {
            users: 'Team Members',
            tickets: 'Tickets This Month',
            storage: 'Storage',
            api_calls: 'API Calls This Month'
        };
        return names[type] || type;
    }
    
    function formatValue(value, type) {
        if (type === 'storage') {
            return (value / (1024 ** 3)).toFixed(2) + ' GB';
        }
        return value.toLocaleString();
    }
    
    return `
<!DOCTYPE html>
<html>
<head>
    <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background: #f8f9fa; padding: 20px; border-radius: 8px; margin-bottom: 20px; }
        .alert { padding: 15px; margin: 15px 0; border-radius: 8px; }
        .critical { background: #fee; border-left: 4px solid #dc3545; }
        .warning { background: #fff3cd; border-left: 4px solid #ffc107; }
        .btn { display: inline-block; padding: 12px 24px; background: #007bff; color: white; 
               text-decoration: none; border-radius: 6px; margin-top: 20px; }
        .footer { margin-top: 30px; padding-top: 20px; border-top: 1px solid #ddd; 
                  font-size: 12px; color: #666; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h2>Quota Usage Alert</h2>
            <p><strong>Organization:</strong> ${tenant.name}</p>
            <p><strong>Plan:</strong> ${tenant.plan}</p>
            <p><strong>Date:</strong> ${new Date().toLocaleDateString()}</p>
        </div>
        
        ${criticalAlerts.length > 0 ? `
        <h3 style="color: #dc3545;">🚨 Critical Alerts (90%+ usage)</h3>
        ${criticalAlerts.map(alert => `
        <div class="alert critical">
            <strong>${formatLimitType(alert.type)}</strong><br>
            <strong>${alert.percentage}%</strong> used 
            (${formatValue(alert.current, alert.type)} / ${formatValue(alert.limit, alert.type)})<br>
            <strong>${formatValue(alert.remaining, alert.type)}</strong> remaining
        </div>
        `).join('')}
        <p style="color: #dc3545; font-weight: bold;">
            ⚠️ Service may be interrupted when limits are reached. 
            Please upgrade immediately to avoid downtime.
        </p>
        ` : ''}
        
        ${warningAlerts.length > 0 ? `
        <h3 style="color: #ffc107;">⚠️ Warning Alerts (70%+ usage)</h3>
        ${warningAlerts.map(alert => `
        <div class="alert warning">
            <strong>${formatLimitType(alert.type)}</strong><br>
            <strong>${alert.percentage}%</strong> used 
            (${formatValue(alert.current, alert.type)} / ${formatValue(alert.limit, alert.type)})<br>
            <strong>${formatValue(alert.remaining, alert.type)}</strong> remaining
        </div>
        `).join('')}
        ` : ''}
        
        <p>We recommend upgrading your plan to ensure uninterrupted service.</p>
        
        <a href="${APP_URL}/settings/billing" class="btn">
            Upgrade Plan Now
        </a>
        
        <div class="footer">
            <p><strong>About Quota Limits:</strong></p>
            <ul>
                <li><strong>Monthly limits</strong> (Tickets, API Calls) reset on the 1st of each month</li>
                <li><strong>Storage</strong> is cumulative and doesn't reset</li>
                <li><strong>Team Members</strong> count doesn't reset but can be reduced</li>
            </ul>
            <p>Questions? ${SUPPORT_EMAIL ? `Contact support at ${SUPPORT_EMAIL}` : 'Contact your administrator'}</p>
        </div>
    </div>
</body>
</html>
    `;
}

/**
 * Send monthly reset notification to all tenants
 * Run on 1st of each month at 9 AM
 */
export async function sendMonthlyResetNotifications() {
    console.log('📧 Sending monthly reset notifications...');
    
    try {
        const tenantsResult = await pool.query(
            'SELECT id, name, plan FROM tenants WHERE active = true'
        );
        
        for (const tenant of tenantsResult.rows) {
            const adminsResult = await pool.query(
                `SELECT u.email, u.name 
                 FROM users u
                 JOIN tenant_memberships tm ON u.id = tm.user_id
                 WHERE tm.tenant_id = $1 
                 AND tm.role IN ('global_admin', 'tenant_admin')`,
                [tenant.id]
            );
            
            const subject = `📊 Monthly Quota Reset for ${tenant.name}`;
            const html = `
<!DOCTYPE html>
<html>
<head>
    <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background: #d4edda; padding: 20px; border-radius: 8px; margin-bottom: 20px; }
        .btn { display: inline-block; padding: 12px 24px; background: #28a745; color: white; 
               text-decoration: none; border-radius: 6px; margin-top: 20px; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h2>✅ Your Monthly Quotas Have Reset</h2>
            <p><strong>Organization:</strong> ${tenant.name}</p>
            <p><strong>Date:</strong> ${new Date().toLocaleDateString()}</p>
        </div>
        
        <p>Good news! Your monthly quotas have been reset for the new month:</p>
        
        <ul>
            <li><strong>Tickets:</strong> Counter reset to 0</li>
            <li><strong>API Calls:</strong> Counter reset to 0</li>
        </ul>
        
        <p><strong>Note:</strong> Storage and Team Members quotas are not reset monthly.</p>
        
        <a href="${APP_URL}/dashboard/usage" class="btn">
            View Current Usage
        </a>
        
        <p style="margin-top: 30px; color: #666; font-size: 14px;">
            Questions? ${SUPPORT_EMAIL ? `Contact support at ${SUPPORT_EMAIL}` : 'Contact your administrator'}
        </p>
    </div>
</body>
</html>
            `;
            
            for (const admin of adminsResult.rows) {
                await sendEmail(admin.email, subject, html, tenant.id);
            }
        }
        
        console.log(`✅ Reset notifications sent to all tenants`);
    } catch (error) {
        console.error('❌ Error sending reset notifications:', error);
    }
}

/**
 * Send plan upgrade confirmation email
 */
export async function sendPlanUpgradeEmail(tenantId, oldPlan, newPlan) {
    console.log(`📧 Sending plan upgrade email for tenant ${tenantId}: ${oldPlan} -> ${newPlan}`);
    
    try {
        const tenantResult = await pool.query('SELECT name FROM tenants WHERE id = $1', [tenantId]);
        const tenant = tenantResult.rows[0];
        
        const adminsResult = await pool.query(
            `SELECT u.email, u.name 
             FROM users u
             JOIN tenant_memberships tm ON u.id = tm.user_id
             WHERE tm.tenant_id = $1 
             AND tm.role IN ('global_admin', 'tenant_admin')`,
            [tenantId]
        );
        
        const limits = await getTenantLimits(tenantId);
        
        const subject = `🎉 Plan Upgraded Successfully for ${tenant.name}`;
        const html = `
<!DOCTYPE html>
<html>
<head>
    <style>
        body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
        .container { max-width: 600px; margin: 0 auto; padding: 20px; }
        .header { background: #d1ecf1; padding: 20px; border-radius: 8px; margin-bottom: 20px; }
        .limits { background: #f8f9fa; padding: 15px; border-radius: 8px; margin: 20px 0; }
        .btn { display: inline-block; padding: 12px 24px; background: #007bff; color: white; 
               text-decoration: none; border-radius: 6px; margin-top: 20px; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h2>🎉 Your Plan Has Been Upgraded!</h2>
            <p><strong>Organization:</strong> ${tenant.name}</p>
            <p><strong>Previous Plan:</strong> ${oldPlan}</p>
            <p><strong>New Plan:</strong> ${newPlan}</p>
            <p><strong>Effective:</strong> Immediately</p>
        </div>
        
        <p>Congratulations! Your plan has been successfully upgraded.</p>
        
        <div class="limits">
            <h3>Your New Limits:</h3>
            <ul>
                <li><strong>Team Members:</strong> ${limits.max_users === -1 ? 'Unlimited' : limits.max_users}</li>
                <li><strong>Tickets per Month:</strong> ${limits.max_tickets_per_month === -1 ? 'Unlimited' : limits.max_tickets_per_month.toLocaleString()}</li>
                <li><strong>Storage:</strong> ${limits.max_storage_gb === -1 ? 'Unlimited' : limits.max_storage_gb + ' GB'}</li>
                <li><strong>API Calls per Month:</strong> ${limits.max_api_calls_per_month === -1 ? 'Unlimited' : limits.max_api_calls_per_month.toLocaleString()}</li>
            </ul>
        </div>
        
        <p>Your new limits are active immediately. Start using your enhanced capabilities right away!</p>
        
        <a href="${APP_URL}/dashboard/usage" class="btn">
            View Usage Dashboard
        </a>
        
        <p style="margin-top: 30px; color: #666; font-size: 14px;">
            Need help? ${SUPPORT_EMAIL ? `Contact support at ${SUPPORT_EMAIL}` : 'Contact your administrator'}
        </p>
    </div>
</body>
</html>
        `;
        
        for (const admin of adminsResult.rows) {
            await sendEmail(admin.email, subject, html, tenantId);
        }
        
        console.log(`✅ Plan upgrade email sent`);
    } catch (error) {
        console.error('❌ Error sending plan upgrade email:', error);
    }
}

// Run as standalone script
if (import.meta.url === `file://${process.argv[1]}`) {
    monitorQuotaUsage().then(() => process.exit(0)).catch(err => {
        console.error(err);
        process.exit(1);
    });
}
