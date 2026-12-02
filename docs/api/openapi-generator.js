#!/usr/bin/env node

/**
 * FlowTicket OpenAPI 3.0 Specification Generator
 * 
 * Generates comprehensive OpenAPI/Swagger specifications for all 27 microservices.
 * Run with: node openapi-generator.js
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// OpenAPI 3.0 base template
const createBaseSpec = (serviceName, serviceDescription, port) => ({
  openapi: '3.0.3',
  info: {
    title: `FlowTicket ${serviceName} API`,
    description: serviceDescription,
    version: '1.0.0',
    contact: {
      name: 'FlowTicket API Support',
      email: 'api@flowticket.com',
      url: 'https://docs.flowticket.com'
    },
    license: {
      name: 'MIT',
      url: 'https://opensource.org/licenses/MIT'
    }
  },
  servers: [
    {
      url: `http://localhost:${port}`,
      description: 'Development server'
    },
    {
      url: `http://localhost:3080/api`,
      description: 'Development (via API Gateway)'
    },
    {
      url: 'https://api.flowticket.com',
      description: 'Production server'
    },
    {
      url: 'https://staging-api.flowticket.com',
      description: 'Staging server'
    }
  ],
  tags: [],
  paths: {},
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'JWT token obtained from /api/auth/login'
      },
      tenantId: {
        type: 'apiKey',
        in: 'header',
        name: 'x-tenant-id',
        description: 'Tenant identifier for multi-tenant isolation'
      }
    },
    schemas: {},
    responses: {
      UnauthorizedError: {
        description: 'Authentication token is missing or invalid',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                error: { type: 'string', example: 'Unauthorized' },
                message: { type: 'string', example: 'Invalid or expired token' }
              }
            }
          }
        }
      },
      ForbiddenError: {
        description: 'User does not have permission to access this resource',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                error: { type: 'string', example: 'Forbidden' },
                message: { type: 'string', example: 'Insufficient permissions' }
              }
            }
          }
        }
      },
      NotFoundError: {
        description: 'The requested resource was not found',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                error: { type: 'string', example: 'Not Found' },
                message: { type: 'string', example: 'Resource not found' }
              }
            }
          }
        }
      },
      ValidationError: {
        description: 'Request validation failed',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                error: { type: 'string', example: 'Validation Error' },
                message: { type: 'string', example: 'Invalid request data' },
                details: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      field: { type: 'string' },
                      message: { type: 'string' }
                    }
                  }
                }
              }
            }
          }
        }
      },
      RateLimitError: {
        description: 'Rate limit exceeded',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                error: { type: 'string', example: 'Rate Limit Exceeded' },
                message: { type: 'string', example: 'Too many requests' },
                retryAfter: { type: 'integer', example: 60 }
              }
            }
          }
        }
      }
    }
  },
  security: [
    {
      bearerAuth: [],
      tenantId: []
    }
  ]
});

// Service definitions
const services = [
  {
    name: 'Authentication Service',
    port: 3001,
    description: 'User authentication and authorization with JWT tokens',
    tags: ['Authentication', 'Users', 'Sessions']
  },
  {
    name: 'Ticket Service',
    port: 3002,
    description: 'Core ticket management including CRUD operations, assignments, and status tracking',
    tags: ['Tickets', 'Comments', 'Attachments']
  },
  {
    name: 'Analytics Service',
    port: 3003,
    description: 'Analytics and metrics dashboard with real-time KPIs',
    tags: ['Analytics', 'Metrics', 'Dashboard']
  },
  {
    name: 'User Service',
    port: 3004,
    description: 'User profile management, teams, and permissions',
    tags: ['Users', 'Teams', 'Permissions']
  },
  {
    name: 'Tenant Service',
    port: 3005,
    description: 'Multi-tenant organization management and isolation',
    tags: ['Tenants', 'Organizations']
  },
  {
    name: 'Workflow Service',
    port: 3006,
    description: 'Workflow automation engine with triggers and actions',
    tags: ['Workflows', 'Automation', 'Rules']
  },
  {
    name: 'Reports Service',
    port: 3007,
    description: 'Custom report generation and scheduling',
    tags: ['Reports', 'Export', 'Scheduling']
  },
  {
    name: 'Knowledge Base Service',
    port: 3008,
    description: 'Knowledge base articles and documentation management',
    tags: ['Knowledge Base', 'Articles', 'Categories']
  },
  {
    name: 'Notification Service',
    port: 3009,
    description: 'Multi-channel notifications (Email, Slack, Teams, SMS)',
    tags: ['Notifications', 'Email', 'Webhooks']
  },
  {
    name: 'Files Service',
    port: 3010,
    description: 'File upload and attachment management with 10MB limit',
    tags: ['Files', 'Uploads', 'Attachments']
  },
  {
    name: 'Configuration Service',
    port: 3011,
    description: 'System configuration and settings management',
    tags: ['Configuration', 'Settings']
  },
  {
    name: 'CMDB Service',
    port: 3012,
    description: 'Configuration Management Database for IT assets',
    tags: ['CMDB', 'Assets', 'Configuration Items']
  },
  {
    name: 'Cloud Monitoring Service',
    port: 3013,
    description: 'Infrastructure monitoring and health checks',
    tags: ['Monitoring', 'Health', 'Metrics']
  },
  {
    name: 'API Security Service',
    port: 3014,
    description: 'API rate limiting, OAuth, and security policies',
    tags: ['Security', 'OAuth', 'Rate Limiting']
  },
  {
    name: 'Documentation Engine',
    port: 3015,
    description: 'API documentation generation and management',
    tags: ['Documentation', 'API Docs']
  },
  {
    name: 'AI Assistant Service',
    port: 3017,
    description: 'AI-powered chatbot and ticket suggestions',
    tags: ['AI', 'Chatbot', 'Suggestions']
  },
  {
    name: 'SLA Service',
    port: 3017,
    description: 'Service Level Agreement tracking and compliance',
    tags: ['SLA', 'Compliance', 'Escalation']
  },
  {
    name: 'Integration Engine',
    port: 3018,
    description: 'Third-party integrations and webhooks',
    tags: ['Integrations', 'Webhooks', 'External APIs']
  },
  {
    name: 'Search Service',
    port: 3019,
    description: 'MeiliSearch-powered full-text search across all entities',
    tags: ['Search', 'Full-text', 'Indexing']
  },
  {
    name: 'Board Service',
    port: 3020,
    description: 'Kanban boards and sprint management',
    tags: ['Boards', 'Kanban', 'Sprints']
  },
  {
    name: 'WebSocket Service',
    port: 3021,
    description: 'Real-time updates and live notifications via WebSocket',
    tags: ['WebSocket', 'Real-time', 'Live Updates']
  },
  {
    name: 'SSO Service',
    port: 3030,
    description: 'Single Sign-On with SAML and OAuth providers',
    tags: ['SSO', 'SAML', 'OAuth']
  },
  {
    name: 'AI Enhanced Service',
    port: 3031,
    description: 'AI-powered features including smart routing and classification',
    tags: ['AI', 'Classification', 'Routing']
  },
  {
    name: 'Advanced Analytics Service',
    port: 3032,
    description: 'Machine learning insights and predictions',
    tags: ['ML', 'Predictions', 'Insights']
  },
  {
    name: 'Security Hardening Service',
    port: 3033,
    description: 'Security scans and vulnerability detection',
    tags: ['Security', 'Scanning', 'Vulnerabilities']
  },
  {
    name: 'Performance Optimization Service',
    port: 3034,
    description: 'Performance monitoring and optimization',
    tags: ['Performance', 'Optimization', 'Monitoring']
  }
];

// Generate OpenAPI spec for each service
function generateSpecs() {
  console.log('🚀 Generating OpenAPI specifications...\n');
  
  const outputDir = path.join(__dirname);
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }
  
  services.forEach(service => {
    const spec = createBaseSpec(service.name, service.description, service.port);
    spec.tags = service.tags.map(tag => ({ name: tag }));
    
    // Add service-specific paths based on common patterns
    addCommonPaths(spec, service);
    
    const filename = `${service.name.toLowerCase().replace(/ /g, '-')}-openapi.yaml`;
    const filepath = path.join(outputDir, filename);
    
    // Convert to YAML format
    const yamlContent = convertToYAML(spec);
    fs.writeFileSync(filepath, yamlContent);
    
    console.log(`✅ Generated: ${filename}`);
  });
  
  console.log(`\n✨ Generated ${services.length} OpenAPI specifications!`);
  console.log(`📁 Output directory: ${outputDir}`);
}

// Add common paths based on service type
function addCommonPaths(spec, service) {
  // Health check endpoint (all services)
  spec.paths['/health'] = {
    get: {
      summary: 'Health check',
      description: 'Check if the service is running and healthy',
      tags: ['Health'],
      security: [],
      responses: {
        '200': {
          description: 'Service is healthy',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  status: { type: 'string', example: 'ok' },
                  service: { type: 'string', example: service.name },
                  timestamp: { type: 'string', format: 'date-time' }
                }
              }
            }
          }
        }
      }
    }
  };
  
  // Service-specific paths (examples - would be extracted from actual code)
  if (service.name === 'Authentication Service') {
    addAuthenticationPaths(spec);
  } else if (service.name === 'Ticket Service') {
    addTicketPaths(spec);
  } else if (service.name === 'Knowledge Base Service') {
    addKnowledgeBasePaths(spec);
  }
  // Add more service-specific paths...
}

// Authentication Service paths
function addAuthenticationPaths(spec) {
  spec.paths['/api/auth/login'] = {
    post: {
      summary: 'User login',
      description: 'Authenticate user and receive JWT tokens',
      tags: ['Authentication'],
      security: [],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['email', 'password'],
              properties: {
                email: { type: 'string', format: 'email', example: 'user@example.com' },
                password: { type: 'string', format: 'password', example: 'SecurePass123!' }
              }
            }
          }
        }
      },
      responses: {
        '200': {
          description: 'Login successful',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  token: { type: 'string', description: 'JWT access token' },
                  refreshToken: { type: 'string', description: 'JWT refresh token' },
                  expiresIn: { type: 'integer', example: 3600, description: 'Token expiry in seconds' },
                  user: {
                    type: 'object',
                    properties: {
                      id: { type: 'integer' },
                      email: { type: 'string' },
                      name: { type: 'string' },
                      role: { type: 'string', enum: ['admin', 'agent', 'user'] }
                    }
                  }
                }
              }
            }
          }
        },
        '401': {
          '$ref': '#/components/responses/UnauthorizedError'
        },
        '422': {
          '$ref': '#/components/responses/ValidationError'
        },
        '429': {
          '$ref': '#/components/responses/RateLimitError'
        }
      }
    }
  };
  
  spec.paths['/api/auth/refresh'] = {
    post: {
      summary: 'Refresh access token',
      description: 'Get a new access token using refresh token',
      tags: ['Authentication'],
      security: [],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['refreshToken'],
              properties: {
                refreshToken: { type: 'string', description: 'JWT refresh token' }
              }
            }
          }
        }
      },
      responses: {
        '200': {
          description: 'Token refreshed successfully',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  token: { type: 'string' },
                  refreshToken: { type: 'string' },
                  expiresIn: { type: 'integer', example: 3600 }
                }
              }
            }
          }
        },
        '401': { '$ref': '#/components/responses/UnauthorizedError' }
      }
    }
  };
  
  spec.paths['/api/auth/logout'] = {
    post: {
      summary: 'User logout',
      description: 'Invalidate current session and tokens',
      tags: ['Authentication'],
      responses: {
        '200': {
          description: 'Logout successful',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  message: { type: 'string', example: 'Logged out successfully' }
                }
              }
            }
          }
        }
      }
    }
  };
}

// Ticket Service paths
function addTicketPaths(spec) {
  spec.paths['/api/tickets'] = {
    get: {
      summary: 'List tickets',
      description: 'Get paginated list of tickets with optional filters',
      tags: ['Tickets'],
      parameters: [
        {
          name: 'page',
          in: 'query',
          schema: { type: 'integer', default: 1 },
          description: 'Page number'
        },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', default: 20, maximum: 100 },
          description: 'Items per page'
        },
        {
          name: 'status',
          in: 'query',
          schema: { type: 'string', enum: ['open', 'in-progress', 'pending', 'resolved', 'closed'] },
          description: 'Filter by status'
        },
        {
          name: 'priority',
          in: 'query',
          schema: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
          description: 'Filter by priority'
        },
        {
          name: 'search',
          in: 'query',
          schema: { type: 'string' },
          description: 'Full-text search query'
        }
      ],
      responses: {
        '200': {
          description: 'List of tickets',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  tickets: {
                    type: 'array',
                    items: { '$ref': '#/components/schemas/Ticket' }
                  },
                  pagination: {
                    type: 'object',
                    properties: {
                      page: { type: 'integer' },
                      limit: { type: 'integer' },
                      total: { type: 'integer' },
                      totalPages: { type: 'integer' }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    post: {
      summary: 'Create ticket',
      description: 'Create a new support ticket',
      tags: ['Tickets'],
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: { '$ref': '#/components/schemas/TicketCreate' }
          }
        }
      },
      responses: {
        '201': {
          description: 'Ticket created successfully',
          content: {
            'application/json': {
              schema: { '$ref': '#/components/schemas/Ticket' }
            }
          }
        },
        '422': { '$ref': '#/components/responses/ValidationError' }
      }
    }
  };
  
  // Add schema definitions
  spec.components.schemas.Ticket = {
    type: 'object',
    properties: {
      id: { type: 'integer', example: 123 },
      title: { type: 'string', example: 'Login page not loading' },
      description: { type: 'string', example: 'When I try to access the login page...' },
      status: { type: 'string', enum: ['open', 'in-progress', 'pending', 'resolved', 'closed'] },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
      category: { type: 'string', example: 'technical-issue' },
      assigneeId: { type: 'integer', nullable: true },
      creatorId: { type: 'integer' },
      tenantId: { type: 'string' },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' }
    }
  };
  
  spec.components.schemas.TicketCreate = {
    type: 'object',
    required: ['title', 'description'],
    properties: {
      title: { type: 'string', minLength: 3, maxLength: 200 },
      description: { type: 'string', minLength: 10 },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'], default: 'medium' },
      category: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } }
    }
  };
}

// Knowledge Base paths
function addKnowledgeBasePaths(spec) {
  spec.paths['/api/knowledge-base/search'] = {
    get: {
      summary: 'Search articles',
      description: 'Full-text search across knowledge base articles',
      tags: ['Knowledge Base'],
      parameters: [
        {
          name: 'q',
          in: 'query',
          required: true,
          schema: { type: 'string' },
          description: 'Search query'
        },
        {
          name: 'category',
          in: 'query',
          schema: { type: 'string' },
          description: 'Filter by category'
        },
        {
          name: 'limit',
          in: 'query',
          schema: { type: 'integer', default: 10, maximum: 50 },
          description: 'Number of results'
        }
      ],
      responses: {
        '200': {
          description: 'Search results',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  articles: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'integer' },
                        title: { type: 'string' },
                        excerpt: { type: 'string' },
                        category: { type: 'string' },
                        score: { type: 'number', format: 'float' }
                      }
                    }
                  },
                  total: { type: 'integer' }
                }
              }
            }
          }
        }
      }
    }
  };
}

// Convert JSON to YAML (simplified)
function convertToYAML(obj, indent = 0) {
  let yaml = '';
  const spaces = '  '.repeat(indent);
  
  if (Array.isArray(obj)) {
    obj.forEach(item => {
      if (typeof item === 'object') {
        yaml += `${spaces}- \n${convertToYAML(item, indent + 1)}`;
      } else {
        yaml += `${spaces}- ${item}\n`;
      }
    });
  } else if (typeof obj === 'object' && obj !== null) {
    Object.keys(obj).forEach(key => {
      const value = obj[key];
      if (value === null) {
        yaml += `${spaces}${key}: null\n`;
      } else if (Array.isArray(value)) {
        yaml += `${spaces}${key}:\n${convertToYAML(value, indent + 1)}`;
      } else if (typeof value === 'object') {
        yaml += `${spaces}${key}:\n${convertToYAML(value, indent + 1)}`;
      } else if (typeof value === 'string') {
        yaml += `${spaces}${key}: "${value}"\n`;
      } else {
        yaml += `${spaces}${key}: ${value}\n`;
      }
    });
  }
  
  return yaml;
}

// Run generator
generateSpecs();

export { generateSpecs, services };
