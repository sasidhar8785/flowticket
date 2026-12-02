/**
 * Feature Gating System for FlowTicket Enterprise
 * 
 * This module provides:
 * 1. Feature constants and plan mappings
 * 2. Feature checking middleware
 * 3. Usage tracking and limit enforcement
 * 4. Plan-based access control
 */

import { createDatabasePool } from '../microservices/shared/database.js';
import { isPlanEnforcementEnabled as planEnforcementEnabled } from './platform-settings.js';

const pool = createDatabasePool();

// ============================================================================
// FEATURE CONSTANTS - All features available in the system
// ============================================================================

export const FEATURES = {
  // Core Features (Available to all plans)
  TICKET_MANAGEMENT: 'ticket_management',
  BASIC_REPORTING: 'basic_reporting',
  EMAIL_SUPPORT: 'email_support',
  
  // Professional Features
  ADVANCED_REPORTING: 'advanced_reporting',
  PRIORITY_SUPPORT: 'priority_support',
  API_ACCESS: 'api_access',
  CUSTOM_FIELDS: 'custom_fields',
  WORKFLOW_AUTOMATION: 'workflow_automation',
  KNOWLEDGE_BASE: 'knowledge_base',
  SLA_MANAGEMENT: 'sla_management',
  
  // Enterprise Features
  SSO: 'sso',
  ADVANCED_ANALYTICS: 'advanced_analytics',
  CUSTOM_BRANDING: 'custom_branding',
  AUDIT_LOGS: 'audit_logs',
  AUDIT_LOG_ARCHIVAL: 'audit_log_archival',        // Cold storage archival
  AUDIT_LOG_EXPORT: 'audit_log_export',            // Export to external systems
  CMDB: 'cmdb',
  INTELLIGENT_OPS_CENTER: 'intelligent_ops_center',
  ZERO_TRUST_SECURITY: 'zero_trust_security',
  MULTI_TENANT_MANAGEMENT: 'multi_tenant_management',
  UNLIMITED_USERS: 'unlimited_users',
  ADVANCED_INTEGRATIONS: 'advanced_integrations',
  DATA_RETENTION_CUSTOM: 'data_retention_custom',
  COMPLIANCE_REPORTS: 'compliance_reports',
  DEDICATED_SUPPORT: 'dedicated_support',
  
  // Add-on Features (Can be purchased separately)
  BULK_OPERATIONS: 'bulk_operations',
  AI_TICKET_ROUTING: 'ai_ticket_routing',
  SENTIMENT_ANALYSIS: 'sentiment_analysis',
  PREDICTIVE_ANALYTICS: 'predictive_analytics'
};

// ============================================================================
// PLAN DEFINITIONS - What features each plan includes
// ============================================================================

export const PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    features: [
      FEATURES.TICKET_MANAGEMENT,
      FEATURES.BASIC_REPORTING,
      FEATURES.EMAIL_SUPPORT
    ],
    limits: {
      max_users: 2,
      max_tickets_per_month: 25,
      max_storage_gb: 0.25,
      max_api_calls_per_month: 500
    }
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    features: [
      FEATURES.TICKET_MANAGEMENT,
      FEATURES.BASIC_REPORTING,
      FEATURES.EMAIL_SUPPORT,
      FEATURES.KNOWLEDGE_BASE
    ],
    limits: {
      max_users: 10,
      max_tickets_per_month: 500,
      max_storage_gb: 10,
      max_api_calls_per_month: 10000
    }
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    features: [
      FEATURES.TICKET_MANAGEMENT,
      FEATURES.BASIC_REPORTING,
      FEATURES.EMAIL_SUPPORT,
      FEATURES.ADVANCED_REPORTING,
      FEATURES.PRIORITY_SUPPORT,
      FEATURES.API_ACCESS,
      FEATURES.CUSTOM_FIELDS,
      FEATURES.WORKFLOW_AUTOMATION,
      FEATURES.KNOWLEDGE_BASE,
      FEATURES.SLA_MANAGEMENT,
      FEATURES.BULK_OPERATIONS
    ],
    limits: {
      max_users: 50,
      max_tickets_per_month: 5000,
      max_storage_gb: 100,
      max_api_calls_per_month: 50000
    }
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    features: [
      // All features included
      ...Object.values(FEATURES)
    ],
    limits: {
      max_users: -1, // Unlimited
      max_tickets_per_month: -1, // Unlimited
      max_storage_gb: 100,
      max_api_calls_per_month: 200000
    }
  }
};

// ============================================================================
// FEATURE CATEGORIES - For UI organization
// ============================================================================

export const FEATURE_CATEGORIES = {
  core: {
    name: 'Core Features',
    features: [FEATURES.TICKET_MANAGEMENT, FEATURES.BASIC_REPORTING, FEATURES.EMAIL_SUPPORT]
  },
  automation: {
    name: 'Automation & Workflows',
    features: [FEATURES.WORKFLOW_AUTOMATION, FEATURES.SLA_MANAGEMENT, FEATURES.AI_TICKET_ROUTING]
  },
  analytics: {
    name: 'Analytics & Reporting',
    features: [FEATURES.ADVANCED_REPORTING, FEATURES.ADVANCED_ANALYTICS, FEATURES.PREDICTIVE_ANALYTICS]
  },
  security: {
    name: 'Security & Compliance',
    features: [FEATURES.SSO, FEATURES.AUDIT_LOGS, FEATURES.AUDIT_LOG_ARCHIVAL, FEATURES.AUDIT_LOG_EXPORT, FEATURES.ZERO_TRUST_SECURITY, FEATURES.COMPLIANCE_REPORTS]
  },
  enterprise: {
    name: 'Enterprise Features',
    features: [FEATURES.CMDB, FEATURES.INTELLIGENT_OPS_CENTER, FEATURES.MULTI_TENANT_MANAGEMENT, FEATURES.CUSTOM_BRANDING]
  }
};

// ============================================================================
// FEATURE CACHE - In-memory cache for tenant features
// ============================================================================

const featureCache = new Map();

// Self-hosted (open-source) installs are unlimited by default: every feature on, no usage caps.
// Set FLOWTICKET_PLAN_ENFORCEMENT=true only if you run FlowTicket as a hosted service with paid plans.
export const SELF_HOSTED_LIMITS = Object.freeze({
  max_users: -1,
  max_tickets_per_month: -1,
  max_storage_gb: -1,
  max_api_calls_per_month: -1
});

export const isPlanEnforcementEnabled = () => planEnforcementEnabled(process.env);

function selfHostedFeatures() {
  const features = new Map();
  Object.values(FEATURES).forEach(f => features.set(f, { enabled: true, limit: -1, usage: 0 }));
  features.set('_plan_limits', { ...SELF_HOSTED_LIMITS });
  return features;
}
const CACHE_TTL = Number(process.env.FEATURE_CACHE_TTL_MS) || 60000; // plan changes reach every service within this window

async function getTenantFeatures(tenantId) {
  if (!isPlanEnforcementEnabled()) {
    return selfHostedFeatures();
  }

  const cached = featureCache.get(tenantId);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
    return cached.features;
  }

  try {
    // Get tenant's subscription plan
    const subscriptionQuery = `
      SELECT ts.plan_id, sp.included_features, sp.max_users, sp.max_storage_gb, 
             sp.max_api_calls_per_month, sp.max_tickets_per_month
      FROM tenant_subscriptions ts
      JOIN subscription_plans sp ON ts.plan_id = sp.id
      WHERE ts.tenant_id = $1 AND ts.status = 'active'
      ORDER BY ts.created_at DESC
      LIMIT 1
    `;
    const subscriptionResult = await pool.query(subscriptionQuery, [tenantId]);
    
    // Get individual feature overrides
    const featuresQuery = `
      SELECT feature_name, is_enabled, limit_value, usage_count, limit_type
      FROM tenant_features
      WHERE tenant_id = $1
    `;
    const featuresResult = await pool.query(featuresQuery, [tenantId]);
    
    // Build feature map
    const features = new Map();
    
    // First, apply plan features
    if (subscriptionResult.rows.length > 0) {
      const plan = subscriptionResult.rows[0];
      const planFeatures = plan.included_features || [];
      
      // Check if plan has "all_features" which means enterprise
      if (planFeatures.includes('all_features')) {
        Object.values(FEATURES).forEach(f => {
          features.set(f, { enabled: true, limit: -1, usage: 0 });
        });
      } else {
        planFeatures.forEach(f => {
          features.set(f, { enabled: true, limit: -1, usage: 0 });
        });
      }
      
      // Store plan limits
      features.set('_plan_limits', {
        max_users: plan.max_users,
        max_storage_gb: plan.max_storage_gb,
        max_api_calls_per_month: plan.max_api_calls_per_month,
        max_tickets_per_month: plan.max_tickets_per_month
      });
    } else {
      // No subscription - use free plan defaults
      PLANS.free.features.forEach(f => {
        features.set(f, { enabled: true, limit: -1, usage: 0 });
      });
      features.set('_plan_limits', PLANS.free.limits);
    }
    
    // Apply individual feature overrides
    featuresResult.rows.forEach(row => {
      features.set(row.feature_name, {
        enabled: row.is_enabled,
        limit: row.limit_value,
        usage: row.usage_count || 0,
        limitType: row.limit_type
      });
    });
    
    // Cache the result
    featureCache.set(tenantId, {
      features,
      timestamp: Date.now()
    });
    
    return features;
  } catch (error) {
    console.error('Error fetching tenant features:', error);
    // Return free plan features as fallback
    const fallback = new Map();
    PLANS.free.features.forEach(f => {
      fallback.set(f, { enabled: true, limit: -1, usage: 0 });
    });
    return fallback;
  }
}

// ============================================================================
// FEATURE CHECK FUNCTIONS
// ============================================================================

/**
 * Check if a tenant has access to a specific feature
 */
export async function checkFeatureAccess(tenantId, featureName) {
  const features = await getTenantFeatures(tenantId);
  const feature = features.get(featureName);
  
  if (!feature) {
    return { allowed: false, reason: 'Feature not available in your plan' };
  }
  
  if (!feature.enabled) {
    return { allowed: false, reason: 'Feature is disabled for your tenant' };
  }
  
  // Check usage limits if applicable
  if (feature.limit && feature.limit > 0 && feature.usage >= feature.limit) {
    return { 
      allowed: false, 
      reason: `Feature limit reached (${feature.usage}/${feature.limit})`,
      limit: feature.limit,
      usage: feature.usage
    };
  }
  
  return { allowed: true };
}

/**
 * Increment usage count for a feature
 */
export async function incrementFeatureUsage(tenantId, featureName, amount = 1) {
  try {
    const query = `
      UPDATE tenant_features 
      SET usage_count = COALESCE(usage_count, 0) + $1,
          updated_at = CURRENT_TIMESTAMP
      WHERE tenant_id = $2 AND feature_name = $3
      RETURNING usage_count, limit_value
    `;
    
    const result = await pool.query(query, [amount, tenantId, featureName]);
    
    // Invalidate cache
    featureCache.delete(tenantId);
    
    if (result.rows.length > 0) {
      return {
        usage: result.rows[0].usage_count,
        limit: result.rows[0].limit_value
      };
    }
    
    return null;
  } catch (error) {
    console.error('Error incrementing feature usage:', error);
    return null;
  }
}

/**
 * Clear feature cache for a tenant (call after plan changes)
 */
export function clearFeatureCache(tenantId) {
  if (tenantId) {
    featureCache.delete(tenantId);
  } else {
    featureCache.clear();
  }
}

// ============================================================================
// EXPRESS MIDDLEWARE
// ============================================================================

/**
 * Middleware to require a specific feature
 * Usage: app.get('/api/analytics', requireFeature('advanced_analytics'), handler)
 */
export function requireFeature(featureName, options = {}) {
  const { 
    incrementUsage = false,
    customMessage = null,
    allowGlobalAdmin = true 
  } = options;
  
  return async (req, res, next) => {
    try {
      const tenantId = req.effectiveTenantId || req.user?.tenantId;
      
      if (!tenantId) {
        return res.status(401).json({
          success: false,
          error: 'Tenant ID required for feature access'
        });
      }
      
      // Global admins bypass feature checks if option enabled
      if (allowGlobalAdmin && req.user?.role === 'global_admin') {
        if (incrementUsage) {
          await incrementFeatureUsage(tenantId, featureName);
        }
        return next();
      }
      
      const access = await checkFeatureAccess(tenantId, featureName);
      
      if (!access.allowed) {
        console.log(`🚫 Feature blocked: ${featureName} for tenant ${tenantId} - ${access.reason}`);
        return res.status(403).json({
          success: false,
          error: customMessage || access.reason,
          feature: featureName,
          upgrade_required: true,
          current_usage: access.usage,
          limit: access.limit
        });
      }
      
      // Increment usage if required
      if (incrementUsage) {
        await incrementFeatureUsage(tenantId, featureName);
      }
      
      next();
    } catch (error) {
      console.error('Feature gate error:', error);
      // Fail open with warning in development, fail closed in production
      if (process.env.NODE_ENV === 'production') {
        return res.status(500).json({
          success: false,
          error: 'Feature access check failed'
        });
      }
      next();
    }
  };
}

/**
 * Middleware to check multiple features (any one must be available)
 */
export function requireAnyFeature(featureNames, options = {}) {
  return async (req, res, next) => {
    const tenantId = req.effectiveTenantId || req.user?.tenantId;
    
    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: 'Tenant ID required'
      });
    }
    
    // Global admin bypass
    if (options.allowGlobalAdmin !== false && req.user?.role === 'global_admin') {
      return next();
    }
    
    for (const featureName of featureNames) {
      const access = await checkFeatureAccess(tenantId, featureName);
      if (access.allowed) {
        return next();
      }
    }
    
    return res.status(403).json({
      success: false,
      error: 'None of the required features are available in your plan',
      features_required: featureNames,
      upgrade_required: true
    });
  };
}

/**
 * Middleware to check all features (all must be available)
 */
export function requireAllFeatures(featureNames, options = {}) {
  return async (req, res, next) => {
    const tenantId = req.effectiveTenantId || req.user?.tenantId;
    
    if (!tenantId) {
      return res.status(401).json({
        success: false,
        error: 'Tenant ID required'
      });
    }
    
    // Global admin bypass
    if (options.allowGlobalAdmin !== false && req.user?.role === 'global_admin') {
      return next();
    }
    
    const missingFeatures = [];
    
    for (const featureName of featureNames) {
      const access = await checkFeatureAccess(tenantId, featureName);
      if (!access.allowed) {
        missingFeatures.push({ feature: featureName, reason: access.reason });
      }
    }
    
    if (missingFeatures.length > 0) {
      return res.status(403).json({
        success: false,
        error: 'Some required features are not available in your plan',
        missing_features: missingFeatures,
        upgrade_required: true
      });
    }
    
    next();
  };
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Get all features for a tenant (for API response)
 */
export async function getAllTenantFeatures(tenantId) {
  const features = await getTenantFeatures(tenantId);
  const result = {};
  
  for (const [key, value] of features.entries()) {
    if (!key.startsWith('_')) {
      result[key] = value;
    }
  }
  
  return result;
}

/**
 * Get plan limits for a tenant
 */
export async function getTenantLimits(tenantId) {
  const features = await getTenantFeatures(tenantId);
  return features.get('_plan_limits') || PLANS.free.limits;
}

/**
 * Check usage against plan limits
 * @param {string} tenantId - The tenant ID
 * @param {string} limitType - Type of limit: 'users', 'tickets', 'storage', 'api_calls'
 * @returns {Object} { allowed: boolean, current: number, limit: number, remaining: number }
 */
export async function checkUsageLimit(tenantId, limitType) {
  if (!isPlanEnforcementEnabled()) {
    return { allowed: true, current: 0, limit: -1, remaining: -1 };
  }
  try {
    const limits = await getTenantLimits(tenantId);
    
    // Get current usage based on limit type
    let currentUsage = 0;
    let limitValue = 0;
    
    switch (limitType) {
      case 'users':
        limitValue = limits.max_users || 3;
        const usersQuery = `SELECT COUNT(*) as count FROM tenant_memberships WHERE tenant_id = $1`;
        const usersResult = await pool.query(usersQuery, [tenantId]);
        currentUsage = parseInt(usersResult.rows[0]?.count || 0);
        break;
        
      case 'tickets':
        limitValue = limits.max_tickets_per_month ?? -1; // NULL on a paid plan = no monthly ticket cap
        const ticketsQuery = `
          SELECT COUNT(*) as count FROM tickets 
          WHERE tenant_id = $1 
          AND created_at >= date_trunc('month', CURRENT_DATE)
        `;
        const ticketsResult = await pool.query(ticketsQuery, [tenantId]);
        currentUsage = parseInt(ticketsResult.rows[0]?.count || 0);
        break;
        
      case 'storage':
        limitValue = (limits.max_storage_gb || 1) * 1024 * 1024 * 1024; // Convert to bytes
        const storageQuery = `
          SELECT COALESCE(SUM(file_size), 0) as total FROM ticket_attachments WHERE tenant_id = $1
        `;
        const storageResult = await pool.query(storageQuery, [tenantId]);
        currentUsage = parseInt(storageResult.rows[0]?.total || 0);
        break;
        
      case 'api_calls':
        limitValue = limits.max_api_calls_per_month || 1000;
        const apiQuery = `
          SELECT COUNT(*) as count FROM audit_logs 
          WHERE tenant_id = $1 
          AND created_at >= date_trunc('month', CURRENT_DATE)
          AND action LIKE 'api_%'
        `;
        const apiResult = await pool.query(apiQuery, [tenantId]);
        currentUsage = parseInt(apiResult.rows[0]?.count || 0);
        break;
        
      default:
        return { allowed: true, current: 0, limit: -1, remaining: -1 };
    }
    
    // -1 means unlimited
    if (limitValue === -1) {
      return { allowed: true, current: currentUsage, limit: -1, remaining: -1, unlimited: true };
    }
    
    const remaining = Math.max(0, limitValue - currentUsage);
    const allowed = currentUsage < limitValue;
    
    return {
      allowed,
      current: currentUsage,
      limit: limitValue,
      remaining,
      percentage: Math.round((currentUsage / limitValue) * 100),
      unlimited: false
    };
  } catch (error) {
    console.error('Error checking usage limit:', error);
    // Fail open in development, fail closed in production
    if (process.env.NODE_ENV === 'production') {
      return { allowed: false, error: 'Failed to check usage limit' };
    }
    return { allowed: true, current: 0, limit: -1, remaining: -1 };
  }
}

/**
 * Middleware to enforce usage limits
 * Usage: app.post('/tickets', requireUsageLimit('tickets'), handler)
 */
export function requireUsageLimit(limitType, options = {}) {
  const { 
    customMessage = null,
    allowGlobalAdmin = true 
  } = options;
  
  return async (req, res, next) => {
    try {
      const tenantId = req.effectiveTenantId || req.user?.tenantId;
      
      if (!tenantId) {
        return res.status(401).json({
          success: false,
          error: 'Tenant ID required for usage limit check'
        });
      }
      
      // Global admins bypass usage limits if option enabled
      if (allowGlobalAdmin && req.user?.role === 'global_admin') {
        return next();
      }
      
      const usage = await checkUsageLimit(tenantId, limitType);
      
      if (!usage.allowed) {
        const limitNames = {
          users: 'team members',
          tickets: 'tickets this month',
          storage: 'storage',
          api_calls: 'API calls this month'
        };
        
        console.log(`🚫 Usage limit reached: ${limitType} for tenant ${tenantId} (${usage.current}/${usage.limit})`);
        
        return res.status(429).json({
          success: false,
          error: customMessage || `You have reached your plan's limit for ${limitNames[limitType]}`,
          limit_type: limitType,
          current: usage.current,
          limit: usage.limit,
          upgrade_required: true
        });
      }
      
      // Attach usage info to request for logging
      req.usageInfo = usage;
      
      next();
    } catch (error) {
      console.error('Usage limit check error:', error);
      if (process.env.NODE_ENV === 'production') {
        return res.status(500).json({
          success: false,
          error: 'Usage limit check failed'
        });
      }
      next();
    }
  };
}

/**
 * Check if feature is in a specific plan
 */
export function isFeatureInPlan(featureName, planId) {
  const plan = PLANS[planId];
  if (!plan) return false;
  return plan.features.includes(featureName);
}

/**
 * Get minimum plan required for a feature
 */
export function getMinimumPlanForFeature(featureName) {
  const planOrder = ['free', 'starter', 'professional', 'enterprise'];
  
  for (const planId of planOrder) {
    if (PLANS[planId].features.includes(featureName)) {
      return planId;
    }
  }
  
  return 'enterprise'; // Default to enterprise for unknown features
}

export default {
  FEATURES,
  PLANS,
  FEATURE_CATEGORIES,
  checkFeatureAccess,
  incrementFeatureUsage,
  clearFeatureCache,
  clearTenantCache: clearFeatureCache,  // Alias for backwards compatibility
  requireFeature,
  requireAnyFeature,
  requireAllFeatures,
  getAllTenantFeatures,
  getTenantLimits,
  checkUsageLimit,
  requireUsageLimit,
  isFeatureInPlan,
  getMinimumPlanForFeature
};
