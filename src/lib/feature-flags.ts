/**
 * Feature Gating System for FlowTicket Frontend
 * 
 * This module provides React hooks and utilities for feature-based access control
 * in the frontend, matching the backend feature gating system.
 */

// ============================================================================
// FEATURE CONSTANTS - Must match backend/shared/feature-gating.js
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
  AUDIT_LOG_ARCHIVAL: 'audit_log_archival',
  AUDIT_LOG_EXPORT: 'audit_log_export',
  CMDB: 'cmdb',
  INTELLIGENT_OPS_CENTER: 'intelligent_ops_center',
  ZERO_TRUST_SECURITY: 'zero_trust_security',
  MULTI_TENANT_MANAGEMENT: 'multi_tenant_management',
  UNLIMITED_USERS: 'unlimited_users',
  ADVANCED_INTEGRATIONS: 'advanced_integrations',
  DATA_RETENTION_CUSTOM: 'data_retention_custom',
  COMPLIANCE_REPORTS: 'compliance_reports',
  DEDICATED_SUPPORT: 'dedicated_support',
  
  // Add-on Features
  BULK_OPERATIONS: 'bulk_operations',
  AI_TICKET_ROUTING: 'ai_ticket_routing',
  SENTIMENT_ANALYSIS: 'sentiment_analysis',
  PREDICTIVE_ANALYTICS: 'predictive_analytics'
} as const;

export type FeatureName = typeof FEATURES[keyof typeof FEATURES];

// ============================================================================
// PLAN DEFINITIONS
// ============================================================================

export const PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    price: 0,
    features: [
      FEATURES.TICKET_MANAGEMENT,
      FEATURES.BASIC_REPORTING,
      FEATURES.EMAIL_SUPPORT
    ],
    limits: {
      max_users: 3,
      max_tickets_per_month: 100,
      max_storage_gb: 1,
      max_api_calls_per_month: 1000
    }
  },
  basic: {
    id: 'basic',
    name: 'Basic',
    price: 29.99,
    features: [
      FEATURES.TICKET_MANAGEMENT,
      FEATURES.BASIC_REPORTING,
      FEATURES.EMAIL_SUPPORT,
      FEATURES.KNOWLEDGE_BASE
    ],
    limits: {
      max_users: 10,
      max_tickets_per_month: 1000,
      max_storage_gb: 5,
      max_api_calls_per_month: 10000
    }
  },
  professional: {
    id: 'professional',
    name: 'Professional',
    price: 79.99,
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
      max_tickets_per_month: 10000,
      max_storage_gb: 25,
      max_api_calls_per_month: 50000
    }
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    price: 199.99,
    features: Object.values(FEATURES),
    limits: {
      max_users: -1, // Unlimited
      max_tickets_per_month: -1,
      max_storage_gb: 100,
      max_api_calls_per_month: 200000
    }
  }
} as const;

export type PlanId = keyof typeof PLANS;

// ============================================================================
// FEATURE METADATA - For UI display
// ============================================================================

export const FEATURE_METADATA: Record<FeatureName, {
  name: string;
  description: string;
  category: string;
  minimumPlan: PlanId;
}> = {
  [FEATURES.TICKET_MANAGEMENT]: {
    name: 'Ticket Management',
    description: 'Create, track, and manage support tickets',
    category: 'Core',
    minimumPlan: 'free'
  },
  [FEATURES.BASIC_REPORTING]: {
    name: 'Basic Reporting',
    description: 'Essential reports and dashboards',
    category: 'Analytics',
    minimumPlan: 'free'
  },
  [FEATURES.EMAIL_SUPPORT]: {
    name: 'Email Support',
    description: 'Email-based ticket creation and notifications',
    category: 'Core',
    minimumPlan: 'free'
  },
  [FEATURES.ADVANCED_REPORTING]: {
    name: 'Advanced Reporting',
    description: 'Custom reports, scheduling, and exports',
    category: 'Analytics',
    minimumPlan: 'professional'
  },
  [FEATURES.PRIORITY_SUPPORT]: {
    name: 'Priority Support',
    description: 'Faster response times and dedicated support queue',
    category: 'Support',
    minimumPlan: 'professional'
  },
  [FEATURES.API_ACCESS]: {
    name: 'API Access',
    description: 'REST API access for integrations',
    category: 'Integration',
    minimumPlan: 'professional'
  },
  [FEATURES.CUSTOM_FIELDS]: {
    name: 'Custom Fields',
    description: 'Add custom fields to tickets and assets',
    category: 'Customization',
    minimumPlan: 'professional'
  },
  [FEATURES.WORKFLOW_AUTOMATION]: {
    name: 'Workflow Automation',
    description: 'Automated ticket routing and actions',
    category: 'Automation',
    minimumPlan: 'professional'
  },
  [FEATURES.KNOWLEDGE_BASE]: {
    name: 'Knowledge Base',
    description: 'Self-service documentation and articles',
    category: 'Core',
    minimumPlan: 'basic'
  },
  [FEATURES.SLA_MANAGEMENT]: {
    name: 'SLA Management',
    description: 'Service level agreements and breach tracking',
    category: 'Automation',
    minimumPlan: 'professional'
  },
  [FEATURES.SSO]: {
    name: 'Single Sign-On (SSO)',
    description: 'SAML/OAuth integration for enterprise authentication',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.ADVANCED_ANALYTICS]: {
    name: 'Advanced Analytics',
    description: 'ML-powered insights and predictions',
    category: 'Analytics',
    minimumPlan: 'enterprise'
  },
  [FEATURES.CUSTOM_BRANDING]: {
    name: 'Custom Branding',
    description: 'White-label with your logo and colors',
    category: 'Customization',
    minimumPlan: 'enterprise'
  },
  [FEATURES.AUDIT_LOGS]: {
    name: 'Audit Logs',
    description: 'Complete audit trail of all actions',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.AUDIT_LOG_ARCHIVAL]: {
    name: 'Audit Log Archival',
    description: 'Archive logs to cold storage for compliance',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.AUDIT_LOG_EXPORT]: {
    name: 'Audit Log Export',
    description: 'Export logs to external systems (SIEM)',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.CMDB]: {
    name: 'CMDB',
    description: 'Configuration Management Database for IT assets',
    category: 'Enterprise',
    minimumPlan: 'enterprise'
  },
  [FEATURES.INTELLIGENT_OPS_CENTER]: {
    name: 'Intelligent Operations Center',
    description: 'AI-powered health scoring and anomaly detection',
    category: 'Enterprise',
    minimumPlan: 'enterprise'
  },
  [FEATURES.ZERO_TRUST_SECURITY]: {
    name: 'Zero-Trust Security',
    description: 'Continuous authentication and device verification',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.MULTI_TENANT_MANAGEMENT]: {
    name: 'Multi-Tenant Management',
    description: 'Manage multiple organizations from one dashboard',
    category: 'Enterprise',
    minimumPlan: 'enterprise'
  },
  [FEATURES.UNLIMITED_USERS]: {
    name: 'Unlimited Users',
    description: 'No limit on team members',
    category: 'Enterprise',
    minimumPlan: 'enterprise'
  },
  [FEATURES.ADVANCED_INTEGRATIONS]: {
    name: 'Advanced Integrations',
    description: 'Connect with enterprise tools (Jira, ServiceNow, etc.)',
    category: 'Integration',
    minimumPlan: 'enterprise'
  },
  [FEATURES.DATA_RETENTION_CUSTOM]: {
    name: 'Custom Data Retention',
    description: 'Configure custom retention policies',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.COMPLIANCE_REPORTS]: {
    name: 'Compliance Reports',
    description: 'SOC2, GDPR, HIPAA compliance reporting',
    category: 'Security',
    minimumPlan: 'enterprise'
  },
  [FEATURES.DEDICATED_SUPPORT]: {
    name: 'Dedicated Support',
    description: 'Named account manager and SLA guarantees',
    category: 'Support',
    minimumPlan: 'enterprise'
  },
  [FEATURES.BULK_OPERATIONS]: {
    name: 'Bulk Operations',
    description: 'Perform actions on multiple tickets at once',
    category: 'Core',
    minimumPlan: 'professional'
  },
  [FEATURES.AI_TICKET_ROUTING]: {
    name: 'AI Ticket Routing',
    description: 'Intelligent automatic ticket assignment',
    category: 'AI',
    minimumPlan: 'enterprise'
  },
  [FEATURES.SENTIMENT_ANALYSIS]: {
    name: 'Sentiment Analysis',
    description: 'AI-powered customer sentiment detection',
    category: 'AI',
    minimumPlan: 'enterprise'
  },
  [FEATURES.PREDICTIVE_ANALYTICS]: {
    name: 'Predictive Analytics',
    description: 'SLA breach predictions and capacity planning',
    category: 'AI',
    minimumPlan: 'enterprise'
  }
};

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Check if a feature is included in a plan
 */
export function isFeatureInPlan(featureName: FeatureName, planId: PlanId): boolean {
  const plan = PLANS[planId];
  if (!plan) return false;
  return (plan.features as readonly string[]).includes(featureName);
}

/**
 * Get the minimum plan required for a feature
 */
export function getMinimumPlanForFeature(featureName: FeatureName): PlanId {
  return FEATURE_METADATA[featureName]?.minimumPlan || 'enterprise';
}

/**
 * Get all features available in a plan
 */
export function getPlanFeatures(planId: PlanId): FeatureName[] {
  const plan = PLANS[planId];
  if (!plan) return [];
  return [...plan.features] as FeatureName[];
}

/**
 * Get features by category
 */
export function getFeaturesByCategory(category: string): FeatureName[] {
  return Object.entries(FEATURE_METADATA)
    .filter(([_, meta]) => meta.category === category)
    .map(([feature, _]) => feature as FeatureName);
}

/**
 * Get all categories
 */
export function getAllCategories(): string[] {
  const categories = new Set(
    Object.values(FEATURE_METADATA).map(meta => meta.category)
  );
  return Array.from(categories);
}

/**
 * Compare two plans and return features difference
 */
export function getUpgradeFeatures(currentPlan: PlanId, targetPlan: PlanId): FeatureName[] {
  const currentFeatures = new Set(getPlanFeatures(currentPlan));
  const targetFeatures = getPlanFeatures(targetPlan);
  
  return targetFeatures.filter(f => !currentFeatures.has(f));
}

export default {
  FEATURES,
  PLANS,
  FEATURE_METADATA,
  isFeatureInPlan,
  getMinimumPlanForFeature,
  getPlanFeatures,
  getFeaturesByCategory,
  getAllCategories,
  getUpgradeFeatures
};
