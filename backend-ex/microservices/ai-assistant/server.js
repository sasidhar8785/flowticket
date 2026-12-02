/**
 * AI Assistant Service
 * In-app help for workflow configuration and feature discovery.
 *
 * NOTE: this service is RULE-BASED (keyword matching over the built-in knowledge base below).
 * It does not call any LLM. For LLM-backed features (smart replies) see ai-enhanced-service, which
 * reads AI_PROVIDER / ANTHROPIC_API_KEY / OPENAI_API_KEY as the shared key and each tenant's own key (Settings > AI assistant).
 */

import express from 'express';
import { createRequire } from 'module';
import { pool } from '../shared/database.js';
import { authenticateToken } from '../shared/auth.js';
import servicePermissions from '../../shared/service-permissions.cjs';
import { createErrorHandler } from '../../shared/validate.js';

// Import simple metrics
const require = createRequire(import.meta.url);
const { setupMetrics } = require('../../shared/simple-metrics.cjs');

const app = express();
const port = process.env.PORT || 3017;

app.use(express.json({ limit: '2mb' }));

// Setup metrics endpoint and middleware
const metricsMiddleware = setupMetrics(app, 'ai-assistant');
app.use(metricsMiddleware);

// Role matrix (backend-ex/shared/service-permissions.cjs, docs/guides/ROLES.md): authenticates and role-checks every
// route before it runs; a route without an entry there falls back to the strict default level.
app.use(servicePermissions.guardFor('ai-assistant', { authenticate: authenticateToken }));

// Everything except /health requires a valid user token.
app.use('/api/v2/ai', authenticateToken);

// ========================================
// AI KNOWLEDGE BASE
// ========================================

const featureKnowledge = {
  tickets: {
    description: 'Ticket management system for creating, tracking, and resolving issues',
    capabilities: [
      'Create and update tickets',
      'Assign tickets to users',
      'Set priorities and categories',
      'Add custom fields',
      'Bulk operations',
      'Advanced filtering and search'
    ],
    commonTasks: [
      'How to create a ticket',
      'How to assign tickets automatically',
      'How to set up custom fields',
      'How to generate ticket reports'
    ]
  },
  
  workflows: {
    description: 'Automation engine for creating complex business processes',
    capabilities: [
      'Visual workflow builder',
      'Multiple node types (trigger, condition, action)',
      'Parallel processing',
      'Loop and delay operations',
      'Custom field integration',
      'Real-time execution monitoring'
    ],
    commonTasks: [
      'How to create an auto-assignment workflow',
      'How to set up escalation rules',
      'How to integrate with external systems',
      'How to test workflow logic'
    ]
  },
  
  customFields: {
    description: 'Flexible data capture system for organization-specific requirements',
    capabilities: [
      'Multiple field types (text, number, dropdown, date)',
      'Validation rules',
      'Workflow integration',
      'Reporting and analytics',
      'Bulk operations'
    ],
    commonTasks: [
      'How to create custom fields',
      'How to use custom fields in workflows',
      'How to generate reports with custom fields'
    ]
  },
  
  integrations: {
    description: 'Connect with external systems and services',
    capabilities: [
      'Slack, Teams, GitHub, Jira integration',
      'Email and SMS notifications',
      'Webhook support',
      'OAuth and API key authentication',
      'Rate limiting and security'
    ],
    commonTasks: [
      'How to set up Slack notifications',
      'How to sync with Jira',
      'How to configure webhooks',
      'How to manage API credentials'
    ]
  }
};

const workflowTemplates = {
  'auto-assign-priority': {
    name: 'Auto-assign High Priority Tickets',
    description: 'Automatically assigns high priority tickets to senior agents',
    useCase: 'Ensure urgent issues get immediate attention',
    complexity: 'Beginner',
    nodes: [
      { type: 'trigger', config: { triggerType: 'ticket_created' } },
      { type: 'condition', config: { field: 'priority', operator: 'equals', value: 'high' } },
      { type: 'action', config: { actionType: 'assign_ticket', assignee: 'senior_agent_queue' } }
    ]
  },
  
  'escalation-workflow': {
    name: 'Ticket Escalation After Delay',
    description: 'Escalates unresolved tickets after specified time period',
    useCase: 'Prevent tickets from being forgotten',
    complexity: 'Intermediate',
    nodes: [
      { type: 'trigger', config: { triggerType: 'ticket_created' } },
      { type: 'delay', config: { duration: 7200, unit: 'seconds' } },
      { type: 'condition', config: { field: 'status', operator: 'equals', value: 'open' } },
      { type: 'action', config: { actionType: 'send_notification', recipients: ['manager@company.com'] } }
    ]
  },
  
  'customer-satisfaction': {
    name: 'Customer Satisfaction Survey',
    description: 'Sends satisfaction survey after ticket resolution',
    useCase: 'Collect feedback to improve service quality',
    complexity: 'Intermediate',
    nodes: [
      { type: 'trigger', config: { triggerType: 'ticket_status_changed', status: 'resolved' } },
      { type: 'delay', config: { duration: 3600, unit: 'seconds' } },
      { type: 'action', config: { actionType: 'send_email', template: 'satisfaction_survey' } }
    ]
  },
  
  'multi-channel-notification': {
    name: 'Multi-channel Critical Alert',
    description: 'Sends critical alerts through multiple channels simultaneously',
    useCase: 'Ensure critical issues get immediate attention',
    complexity: 'Advanced',
    nodes: [
      { type: 'trigger', config: { triggerType: 'ticket_created' } },
      { type: 'condition', config: { field: 'severity', operator: 'equals', value: 'critical' } },
      { type: 'parallel', config: { branches: 3 } },
      { type: 'action', config: { actionType: 'send_slack_message' } },
      { type: 'action', config: { actionType: 'send_teams_message' } },
      { type: 'action', config: { actionType: 'send_sms' } }
    ]
  }
};

// ========================================
// AI RESPONSE GENERATION
// ========================================

/**
 * Generate contextual AI response
 */
function generateAIResponse(message, context) {
  const lowerMessage = message.toLowerCase();
  
  // Workflow creation assistance
  if (lowerMessage.includes('workflow') || lowerMessage.includes('automation')) {
    return generateWorkflowResponse(message, context);
  }
  
  // Feature discovery
  if (lowerMessage.includes('how to') || lowerMessage.includes('help')) {
    return generateHelpResponse(message, context);
  }
  
  // Troubleshooting
  if (lowerMessage.includes('error') || lowerMessage.includes('problem') || lowerMessage.includes('issue')) {
    return generateTroubleshootingResponse(message, context);
  }
  
  // Configuration assistance
  if (lowerMessage.includes('configure') || lowerMessage.includes('setup') || lowerMessage.includes('set up')) {
    return generateConfigurationResponse(message, context);
  }
  
  // Integration help
  if (lowerMessage.includes('integrate') || lowerMessage.includes('connect')) {
    return generateIntegrationResponse(message, context);
  }
  
  // Default response
  return generateDefaultResponse(message, context);
}

/**
 * Generate workflow-specific response
 */
function generateWorkflowResponse(message, context) {
  const lowerMessage = message.toLowerCase();
  
  // Auto-assignment workflow
  if (lowerMessage.includes('assign') && (lowerMessage.includes('priority') || lowerMessage.includes('automatic'))) {
    return {
      response: "I'll help you create a priority-based assignment workflow. This type of workflow automatically assigns tickets to appropriate team members based on priority level.",
      suggestions: [
        {
          type: 'workflow_template',
          title: 'Auto-assign High Priority Tickets',
          action: 'create_workflow',
          data: workflowTemplates['auto-assign-priority']
        },
        {
          type: 'guide',
          title: 'Step-by-step Workflow Guide',
          action: 'open_guide',
          data: { guide: 'workflow_creation_basics' }
        }
      ],
      followUpQuestions: [
        'What priority levels should trigger automatic assignment?',
        'Which team members should receive high priority tickets?',
        'Should there be different assignment rules for different categories?'
      ]
    };
  }
  
  // Escalation workflow
  if (lowerMessage.includes('escalat') || lowerMessage.includes('delay') || lowerMessage.includes('timeout')) {
    return {
      response: "I can help you set up an escalation workflow that automatically escalates tickets after a specified time period. This ensures no tickets are forgotten.",
      suggestions: [
        {
          type: 'workflow_template',
          title: 'Ticket Escalation Workflow',
          action: 'create_workflow',
          data: workflowTemplates['escalation-workflow']
        }
      ],
      followUpQuestions: [
        'How long should we wait before escalating?',
        'Who should receive escalation notifications?',
        'Should escalation rules differ based on priority?'
      ]
    };
  }
  
  // Multi-channel notifications
  if (lowerMessage.includes('notification') && (lowerMessage.includes('multiple') || lowerMessage.includes('channel'))) {
    return {
      response: "I can help you create a multi-channel notification workflow that sends alerts through Slack, Teams, email, and SMS simultaneously for critical issues.",
      suggestions: [
        {
          type: 'workflow_template',
          title: 'Multi-channel Critical Alert',
          action: 'create_workflow',
          data: workflowTemplates['multi-channel-notification']
        }
      ],
      followUpQuestions: [
        'Which communication channels should be included?',
        'What criteria should trigger multi-channel alerts?',
        'Should different channels have different message formats?'
      ]
    };
  }
  
  // General workflow help
  return {
    response: "I can help you create powerful automation workflows. Workflows consist of triggers (what starts the workflow), conditions (decision points), and actions (what gets done automatically).",
    suggestions: [
      {
        type: 'feature_tour',
        title: 'Workflow Builder Tour',
        action: 'start_tour',
        data: { feature: 'workflows' }
      },
      {
        type: 'templates',
        title: 'Browse Workflow Templates',
        action: 'show_templates',
        data: { category: 'workflows' }
      }
    ],
    followUpQuestions: [
      'What specific process would you like to automate?',
      'Are you looking to assign tickets, send notifications, or integrate with external systems?'
    ]
  };
}

/**
 * Generate help response
 */
function generateHelpResponse(message, context) {
  const lowerMessage = message.toLowerCase();
  
  // Ticket creation help
  if (lowerMessage.includes('ticket') && lowerMessage.includes('create')) {
    return {
      response: "Creating tickets is easy! Click the 'Create Ticket' button, fill in the title and description, set the priority, and choose a category. You can also add custom fields and attachments.",
      suggestions: [
        {
          type: 'action',
          title: 'Create Your First Ticket',
          action: 'navigate',
          data: { url: '/tickets/new' }
        },
        {
          type: 'guide',
          title: 'Ticket Creation Guide',
          action: 'open_guide',
          data: { guide: 'ticket_creation' }
        }
      ],
      followUpQuestions: [
        'Would you like help setting up custom fields for tickets?',
        'Do you want to learn about bulk ticket operations?'
      ]
    };
  }
  
  // Custom fields help
  if (lowerMessage.includes('custom field')) {
    return {
      response: "Custom fields let you capture organization-specific data. You can create text fields, dropdowns, date fields, and more. They integrate seamlessly with workflows and reports.",
      suggestions: [
        {
          type: 'action',
          title: 'Create Custom Field',
          action: 'navigate',
          data: { url: '/settings/custom-fields' }
        },
        {
          type: 'guide',
          title: 'Custom Fields Guide',
          action: 'open_guide',
          data: { guide: 'custom_fields' }
        }
      ],
      followUpQuestions: [
        'What type of data do you need to capture?',
        'Should this field be required or optional?'
      ]
    };
  }
  
  // Integration help
  if (lowerMessage.includes('integrat') || lowerMessage.includes('connect')) {
    return {
      response: "Flow Ticket Verse integrates with many external systems including Slack, Teams, GitHub, Jira, and more. Each integration has secure authentication and configurable options.",
      suggestions: [
        {
          type: 'action',
          title: 'Browse Integrations',
          action: 'navigate',
          data: { url: '/settings/integrations' }
        },
        {
          type: 'guide',
          title: 'Integration Setup Guide',
          action: 'open_guide',
          data: { guide: 'integrations' }
        }
      ],
      followUpQuestions: [
        'Which system would you like to integrate with?',
        'Are you looking to send notifications or sync data?'
      ]
    };
  }
  
  return generateFeatureDiscoveryResponse(context);
}

/**
 * Generate feature discovery response
 */
function generateFeatureDiscoveryResponse(context) {
  const currentPage = context?.current_page || '/';
  const userRole = context?.user_role || 'user';
  
  if (currentPage.includes('/tickets')) {
    return {
      response: "You're in the ticket management section. Here you can create, view, update, and manage all tickets. Key features include bulk operations, advanced filtering, and custom fields.",
      suggestions: [
        {
          type: 'feature',
          title: 'Create Ticket',
          action: 'navigate',
          data: { url: '/tickets/new' }
        },
        {
          type: 'feature',
          title: 'Bulk Operations',
          action: 'highlight_feature',
          data: { feature: 'bulk_actions' }
        }
      ]
    };
  }
  
  if (currentPage.includes('/workflows')) {
    return {
      response: "You're in the workflow automation section. Create powerful automations to streamline your processes, from simple auto-assignments to complex multi-step workflows.",
      suggestions: [
        {
          type: 'template',
          title: 'Quick Start Templates',
          action: 'show_templates',
          data: { category: 'workflows' }
        },
        {
          type: 'action',
          title: 'Create Workflow',
          action: 'navigate',
          data: { url: '/workflows' }
        }
      ]
    };
  }
  
  return {
    response: "Welcome to Flow Ticket Verse! I'm here to help you navigate the platform and make the most of its features. What would you like to accomplish today?",
    suggestions: [
      {
        type: 'quick_start',
        title: 'Platform Tour',
        action: 'start_tour',
        data: { tour: 'platform_overview' }
      },
      {
        type: 'feature',
        title: 'Create Your First Ticket',
        action: 'navigate',
        data: { url: '/tickets/new' }
      },
      {
        type: 'feature',
        title: 'Set Up Automation',
        action: 'navigate',
        data: { url: '/workflows' }
      }
    ]
  };
}

/**
 * Generate troubleshooting response
 */
function generateTroubleshootingResponse(message, context) {
  const lowerMessage = message.toLowerCase();
  
  if (lowerMessage.includes('workflow') && (lowerMessage.includes('not working') || lowerMessage.includes('error'))) {
    return {
      response: "I can help troubleshoot workflow issues. Common problems include incorrect trigger conditions, missing permissions, or connectivity issues with external integrations.",
      suggestions: [
        {
          type: 'diagnostic',
          title: 'Check Workflow Logs',
          action: 'show_logs',
          data: { type: 'workflow_executions' }
        },
        {
          type: 'guide',
          title: 'Workflow Troubleshooting Guide',
          action: 'open_guide',
          data: { guide: 'workflow_troubleshooting' }
        }
      ],
      followUpQuestions: [
        'Is the workflow triggering but not completing actions?',
        'Are you seeing any specific error messages?',
        'When did the workflow last work correctly?'
      ]
    };
  }
  
  if (lowerMessage.includes('integration') && lowerMessage.includes('fail')) {
    return {
      response: "Integration failures are often caused by expired credentials, rate limiting, or network connectivity issues. Let's check the integration status and logs.",
      suggestions: [
        {
          type: 'diagnostic',
          title: 'Check Integration Status',
          action: 'test_integrations',
          data: {}
        },
        {
          type: 'action',
          title: 'View Integration Logs',
          action: 'show_logs',
          data: { type: 'integrations' }
        }
      ],
      followUpQuestions: [
        'Which integration is having issues?',
        'When did you first notice the problem?',
        'Have the credentials been updated recently?'
      ]
    };
  }
  
  return {
    response: "I'm here to help troubleshoot any issues you're experiencing. Can you provide more details about the specific problem you're encountering?",
    suggestions: [
      {
        type: 'diagnostic',
        title: 'System Health Check',
        action: 'health_check',
        data: {}
      },
      {
        type: 'support',
        title: 'Contact Support',
        action: 'create_support_ticket',
        data: {}
      }
    ]
  };
}

/**
 * Generate configuration response
 */
function generateConfigurationResponse(message, context) {
  const lowerMessage = message.toLowerCase();
  
  if (lowerMessage.includes('notification')) {
    return {
      response: "I can help you configure notifications through multiple channels including email, Slack, Teams, and SMS. Each notification type can be customized with templates and triggers.",
      suggestions: [
        {
          type: 'config',
          title: 'Email Notifications',
          action: 'configure',
          data: { type: 'email_notifications' }
        },
        {
          type: 'config',
          title: 'Slack Integration',
          action: 'configure',
          data: { type: 'slack_integration' }
        }
      ],
      followUpQuestions: [
        'Which notification channels would you like to set up?',
        'What events should trigger notifications?',
        'Who should receive the notifications?'
      ]
    };
  }
  
  if (lowerMessage.includes('user') || lowerMessage.includes('permission')) {
    return {
      response: "User management includes creating accounts, assigning roles, setting permissions, and organizing teams. I can guide you through the setup process.",
      suggestions: [
        {
          type: 'guide',
          title: 'User Management Guide',
          action: 'open_guide',
          data: { guide: 'user_management' }
        },
        {
          type: 'action',
          title: 'Create User',
          action: 'navigate',
          data: { url: '/users' }
        }
      ]
    };
  }
  
  return generateDefaultResponse(message, context);
}

/**
 * Generate integration response
 */
function generateIntegrationResponse(message, context) {
  const lowerMessage = message.toLowerCase();
  
  if (lowerMessage.includes('slack')) {
    return {
      response: "Setting up Slack integration allows you to send notifications, create tickets from Slack messages, and keep your team updated automatically.",
      suggestions: [
        {
          type: 'integration',
          title: 'Configure Slack',
          action: 'setup_integration',
          data: { integration: 'slack' }
        },
        {
          type: 'guide',
          title: 'Slack Integration Guide',
          action: 'open_guide',
          data: { guide: 'slack_integration' }
        }
      ]
    };
  }
  
  if (lowerMessage.includes('jira')) {
    return {
      response: "Jira integration enables bidirectional sync between Flow Ticket Verse tickets and Jira issues, keeping both systems in sync automatically.",
      suggestions: [
        {
          type: 'integration',
          title: 'Configure Jira',
          action: 'setup_integration',
          data: { integration: 'jira' }
        }
      ]
    };
  }
  
  return {
    response: "Flow Ticket Verse supports many integrations including Slack, Teams, GitHub, Jira, Twilio, SendGrid, and Zapier. Each integration has specific setup requirements and capabilities.",
    suggestions: [
      {
        type: 'feature',
        title: 'Browse All Integrations',
        action: 'navigate',
        data: { url: '/settings/integrations' }
      }
    ]
  };
}

/**
 * Generate default response
 */
function generateDefaultResponse(message, context) {
  // Answer from the built-in product knowledge when the question matches a feature
  const matches = searchFeatures(message || '');
  if (matches.length > 0) {
    const best = matches[0];
    const route = FEATURE_ROUTES[best.feature] || '/dashboard';
    const steps = {
      tickets: 'To create a ticket, open Tickets and choose New ticket (or use Create at the top of the sidebar), fill in the title, description, priority and category, then save.',
      customFields: 'Custom fields add your own questions to tickets. Open Settings, then Custom fields, to add one and choose which categories it applies to.',
      integrations: 'Open Settings, then Integrations, to connect Slack, Teams, Jira or a webhook. API keys live under Settings, then API keys.',
      workflows: 'Open Workflows to build an automation from a trigger, optional conditions and actions.'
    }[best.feature];
    return {
      response: `${steps || best.description} ${best.capabilities.slice(0, 3).join('; ')}.`,
      suggestions: [{ type: 'feature', title: `Open ${best.feature === 'customFields' ? 'custom fields' : best.feature}`, action: 'navigate', data: { url: route } }],
      followUpQuestions: (best.commonTasks || []).slice(0, 3)
    };
  }
  return {
    response: "I'm your AI assistant for Flow Ticket Verse. I can help you with workflows, integrations, troubleshooting, and feature discovery. What would you like to know?",
    suggestions: [
      {
        type: 'quick_action',
        title: 'Create Workflow',
        action: 'navigate',
        data: { url: '/workflows' }
      },
      {
        type: 'quick_action',
        title: 'View Documentation',
        action: 'open_docs',
        data: { section: 'overview' }
      },
      {
        type: 'quick_action',
        title: 'Platform Tour',
        action: 'start_tour',
        data: { tour: 'platform_overview' }
      }
    ],
    followUpQuestions: [
      'Would you like help creating a workflow?',
      'Do you need assistance with integrations?',
      'Are you looking for specific features?'
    ]
  };
}

// ========================================
// API ENDPOINTS
// ========================================

/**
 * Chat completion endpoint
 */
app.post('/api/v2/ai/chat', async (req, res) => {
  try {
    const { message, context, capabilities } = req.body;
    if (typeof message !== 'string' || !message.trim() || message.length > 4000) {
      return res.status(400).json({ success: false, error: 'Write a message of up to 4000 characters.', field: 'message' });
    }
    
    // Generate AI response
    const response = generateAIResponse(message, context);
    
    // Log the interaction
    await logAIInteraction(message, response, context);
    
    res.json({ ...response, source: 'rule-based' });
    
  } catch (error) {
    console.error('AI chat error:', error.message);
    res.status(500).json({
      response: "I'm sorry, I encountered an error processing your request. Please try again or contact support if the issue persists."

    });
  }
});

/**
 * Feature discovery endpoint
 */
app.post('/api/v2/ai/discover', async (req, res) => {
  try {
    const { query, context } = req.body;
    if (typeof query !== 'string' || !query.trim() || query.length > 500) {
      return res.status(400).json({ success: false, error: 'Write a search of up to 500 characters.', field: 'query' });
    }
    
    // Search for relevant features
    const features = searchFeatures(query);
    
    res.json({
      query,
      features,
      suggestions: generateFeatureSuggestions(features, context)
    });
    
  } catch (error) {
    console.error('Feature discovery error:', error);
    res.status(500).json({ error: 'Feature discovery failed' });
  }
});

/**
 * Get workflow templates
 */
app.get('/api/v2/ai/templates', async (req, res) => {
  try {
    const { category, complexity } = req.query;
    
    let templates = Object.entries(workflowTemplates).map(([key, template]) => ({
      id: key,
      ...template
    }));
    
    if (complexity) {
      templates = templates.filter(t => t.complexity.toLowerCase() === complexity.toLowerCase());
    }
    
    res.json({ data: templates });
    
  } catch (error) {
    console.error('Template retrieval error:', error);
    res.status(500).json({ error: 'Failed to get templates' });
  }
});

/**
 * Get contextual help
 */
app.post('/api/v2/ai/help', async (req, res) => {
  try {
    const { context } = req.body;
    
    const help = generateContextualHelp(context);
    
    res.json(help);
    
  } catch (error) {
    console.error('Contextual help error:', error);
    res.status(500).json({ error: 'Failed to generate help' });
  }
});

// ========================================
// HELPER FUNCTIONS
// ========================================

/**
 * Search for features based on query
 */
function searchFeatures(query) {
  const lowerQuery = query.toLowerCase();
  const results = [];
  
  Object.entries(featureKnowledge).forEach(([key, feature]) => {
    const score = calculateRelevanceScore(lowerQuery, feature);
    if (score > 0) {
      results.push({
        feature: key,
        ...feature,
        relevanceScore: score
      });
    }
  });
  
  return results.sort((a, b) => b.relevanceScore - a.relevanceScore);
}

/**
 * Calculate relevance score for feature matching
 */
const STOP_WORDS = new Set(['how', 'what', 'where', 'when', 'with', 'does', 'this', 'that', 'help', 'need', 'want', 'can', 'the', 'and', 'for', 'you', 'your', 'create', 'make']);

function calculateRelevanceScore(query, feature) {
  let score = 0;
  const description = feature.description.toLowerCase();
  const capabilities = feature.capabilities.map((c) => c.toLowerCase());
  const tasks = feature.commonTasks.map((t) => t.toLowerCase());

  // the whole question appears in the text
  if (description.includes(query)) score += 10;
  capabilities.forEach((c) => { if (c.includes(query)) score += 5; });
  tasks.forEach((t) => { if (t.includes(query)) score += 3; });

  // individual words of the question (singular/plural tolerant), ignoring filler words
  const words = (query.match(/[a-z]{3,}/g) || []).filter((w) => !STOP_WORDS.has(w)).map((w) => w.replace(/s$/, ''));
  words.forEach((w) => {
    if (description.includes(w)) score += 4;
    capabilities.forEach((c) => { if (c.includes(w)) score += 2; });
    tasks.forEach((t) => { if (t.includes(w)) score += 2; });
  });

  return score;
}

/**
 * Generate feature suggestions
 */
// Where each feature of featureKnowledge lives in the web app
const FEATURE_ROUTES = {
  tickets: '/tickets',
  workflows: '/workflows',
  customFields: '/settings/custom-fields',
  integrations: '/settings/integrations'
};

function generateFeatureSuggestions(features, context) {
  return features.slice(0, 5).map(feature => ({
    type: 'feature',
    title: `Explore ${feature.feature}`,
    description: feature.description,
    action: 'navigate',
    data: { url: FEATURE_ROUTES[feature.feature] || '/dashboard' }
  }));
}

/**
 * Generate contextual help
 */
function generateContextualHelp(context) {
  const currentPage = context?.current_page || '/';
  const userRole = context?.user_role || 'user';
  
  if (currentPage.includes('/workflows')) {
    return {
      title: 'Workflow Builder Help',
      tips: [
        'Drag nodes from the palette to create your workflow',
        'Connect nodes by dragging from output to input handles',
        'Click on nodes to configure their settings',
        'Use the test button to validate your workflow logic'
      ],
      shortcuts: [
        'Ctrl+S: Save workflow',
        'Ctrl+Z: Undo last action',
        'Delete: Remove selected node'
      ],
      commonIssues: [
        'Nodes not connecting: Make sure to drag from output handle to input handle',
        'Workflow not triggering: Check trigger conditions and permissions',
        'Actions failing: Verify integration credentials and network connectivity'
      ]
    };
  }
  
  return {
    title: 'General Help',
    tips: [
      'Use the search bar to quickly find tickets or features',
      'Click the help icon on any page for contextual assistance',
      'Use keyboard shortcuts to navigate more efficiently'
    ]
  };
}

/**
 * Log AI interactions for improvement
 */
async function logAIInteraction(message, response, context) {
  try {
    await pool.query(`
      INSERT INTO ai_interaction_log (
        id, user_message, ai_response, context, created_at
      ) VALUES (
        gen_random_uuid(), $1, $2, $3, CURRENT_TIMESTAMP
      )
    `, [message, JSON.stringify(response), JSON.stringify(context)]);
  } catch (error) {
    console.error('Failed to log AI interaction:', error.message);
  }
}

// ========================================
// HEALTH CHECK
// ========================================

app.get('/health', (req, res) => {
  res.json({
    status: 'healthy',
    service: 'ai-assistant',
    mode: 'rule-based',
    llm: false,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    features: Object.keys(featureKnowledge),
    templates: Object.keys(workflowTemplates)
  });
});

// Last handler: body-parser errors (413/400), database complaints about input (400/409), everything else a generic 500.
app.use(createErrorHandler({ service: 'ai-assistant' }));

app.listen(port, () => {
  console.log(`🤖 AI Assistant Service running on port ${port}`);
  console.log(`🔍 Health check: http://localhost:${port}/health`);
  console.log(`🧠 Knowledge base: ${Object.keys(featureKnowledge).length} features, ${Object.keys(workflowTemplates).length} templates`);
});

export { app, generateAIResponse, workflowTemplates, featureKnowledge };