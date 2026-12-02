# FlowTicket Enterprise - Microservices Architecture

## 🏗️ Architecture Overview

FlowTicket Enterprise now uses a **production-ready microservices architecture** instead of the previous monolithic approach. This provides better scalability, maintainability, and fault tolerance.

### 📊 Service Architecture

```
┌─────────────────┐    ┌──────────────────┐
│   Frontend      │───▶│   API Gateway    │
│  (React/Vite)   │    │   Port: 3080     │
└─────────────────┘    └──────────────────┘
                                │
                    ┌───────────┼───────────┐
                    │           │           │
             ┌──────▼──────┐   │    ┌──────▼──────┐
             │ Auth Service│   │    │Ticket Service│
             │ Port: 3001  │   │    │ Port: 3002   │
             └─────────────┘   │    └─────────────┘
                               │
          ┌────────────────────┼────────────────────┐
          │                    │                    │
   ┌──────▼──────┐     ┌──────▼──────┐     ┌──────▼──────┐
   │Analytics    │     │User Service │     │Tenant       │
   │Service      │     │Port: 3004   │     │Service      │
   │Port: 3003   │     └─────────────┘     │Port: 3005   │
   └─────────────┘                         └─────────────┘
                               │
                       ┌──────▼──────┐
                       │Workflow     │
                       │Service      │
                       │Port: 3006   │
                       └─────────────┘
                               │
                    ┌─────────▼─────────┐
                    │    Database       │
                    │   PostgreSQL      │
                    │   Port: 5432      │
                    │      Redis        │
                    │   Port: 6379      │
                    └───────────────────┘
```

## 🚀 Services Overview

| Service | Port | Responsibility |
|---------|------|----------------|
| **API Gateway** | 3080 | Routes requests to microservices, Load balancing |
| **Auth Service** | 3001 | Authentication, JWT tokens, Login/Logout |
| **Ticket Service** | 3002 | Ticket CRUD, Comments, Assignments |
| **Analytics Service** | 3003 | Dashboard stats, Reports, Charts |
| **User Service** | 3004 | User management, Profiles, Permissions |
| **Tenant Service** | 3005 | Multi-tenant management, Invitations |
| **Workflow Service** | 3006 | Custom fields, Automation, Workflows |

## 🔧 Quick Start

### Development Mode

1. **Start all services at once:**
   ```bash
   cd backend-ex
   ./start-microservices.sh
   ```

2. **Stop all services:**
   ```bash
   ./stop-microservices.sh
   ```

### Production Mode (Docker)

```bash
cd backend-ex
docker-compose -f docker-compose.microservices.yml up -d
```

## 📡 API Endpoints

All API calls should go through the **API Gateway** at `http://localhost:3080`

### Authentication Routes
- `POST /api/auth/login` - User login
- `POST /api/auth/logout` - User logout  
- `GET /api/auth/verify` - Verify JWT token
- `POST /api/auth/refresh` - Refresh access token

### Ticket Management
- `GET /api/tickets` - List tickets (with pagination & filters)
- `POST /api/tickets` - Create new ticket
- `GET /api/tickets/:id` - Get specific ticket
- `PUT /api/tickets/:id` - Update ticket
- `DELETE /api/tickets/:id` - Delete ticket
- `GET /api/tickets/:id/comments` - Get ticket comments
- `POST /api/tickets/:id/comments` - Add ticket comment

### Dashboard & Analytics
- `GET /api/dashboard/stats` - Dashboard statistics
- `GET /api/dashboard/charts` - Chart data
- `GET /api/analytics/reports` - Detailed reports

### User Management
- `GET /api/users` - List users in tenant
- `POST /api/users` - Create new user
- `GET /api/users/:id` - Get specific user
- `PUT /api/users/:id` - Update user
- `DELETE /api/users/:id` - Deactivate user
- `GET /api/users/me` - Get current user profile
- `PUT /api/users/me` - Update current user profile

### Tenant Management
- `GET /api/tenant` - Get tenant information
- `PUT /api/tenant` - Update tenant settings
- `GET /api/tenant/members` - List tenant members
- `POST /api/tenant/invite` - Invite user to tenant
- `PUT /api/tenant/members/:userId/role` - Update member role
- `DELETE /api/tenant/members/:userId` - Remove member
- `GET /api/tenant/invitations` - Get pending invitations
- `GET /api/tenant/stats` - Tenant statistics

### Workflows & Custom Fields
- `GET /api/custom-fields` - List custom fields
- `POST /api/custom-fields` - Create custom field
- `PUT /api/custom-fields/:id` - Update custom field
- `DELETE /api/custom-fields/:id` - Delete custom field
- `GET /api/entities/:type/:id/field-values` - Get field values
- `PUT /api/entities/:type/:id/field-values` - Update field values
- `GET /api/workflows` - List workflows
- `POST /api/workflows` - Create workflow
- `PUT /api/workflows/:id` - Update workflow
- `DELETE /api/workflows/:id` - Delete workflow
- `POST /api/workflows/:id/execute` - Execute workflow

## 🔒 Security Features

- **JWT Authentication** with access & refresh tokens
- **Rate limiting** on all endpoints
- **CORS protection** configured
- **Input validation** and sanitization
- **SQL injection prevention** with parameterized queries
- **Password hashing** with bcryptjs (12 rounds)
- **Environment-based configuration**

## 📊 Database Schema

All services share the same PostgreSQL database with proper table isolation:

### Core Tables
- `users` - User accounts
- `tenants` - Tenant organizations
- `tenant_memberships` - User-tenant relationships
- `tickets` - Support tickets
- `ticket_comments` - Ticket conversations
- `custom_fields` - Dynamic field definitions
- `custom_field_values` - Field value storage
- `workflows` - Automation rules
- `workflow_executions` - Execution logs

## 🚨 Monitoring & Logs

### Service Health Checks
Each service exposes a health endpoint:
- Auth: `http://localhost:3001/health`
- Tickets: `http://localhost:3002/health`
- Analytics: `http://localhost:3003/health`
- Users: `http://localhost:3004/health`
- Tenants: `http://localhost:3005/health`
- Workflows: `http://localhost:3006/health`
- Gateway: `http://localhost:3080/health`

### Log Files
When running in development mode, logs are stored in:
- `logs/auth-service.log`
- `logs/ticket-service.log`
- `logs/analytics-service.log`
- `logs/user-service.log`
- `logs/tenant-service.log`
- `logs/workflow-service.log`
- `logs/api-gateway.log`

## 🔧 Environment Variables

### Required Environment Variables
```bash
# Database
DATABASE_URL=postgresql://user:pass@localhost:5432/flowticket
REDIS_URL=redis://localhost:6379

# JWT Secrets
JWT_SECRET=your-super-secure-jwt-secret
JWT_REFRESH_SECRET=your-super-secure-refresh-secret
JWT_EXPIRES_IN=24h
JWT_REFRESH_EXPIRES_IN=7d

# Service URLs (for Docker/Production)
AUTH_SERVICE_URL=http://auth-service:3001
TICKET_SERVICE_URL=http://ticket-service:3002
ANALYTICS_SERVICE_URL=http://analytics-service:3003
USER_SERVICE_URL=http://user-service:3004
TENANT_SERVICE_URL=http://tenant-service:3005
WORKFLOW_SERVICE_URL=http://workflow-service:3006

# CORS
CORS_ORIGINS=http://localhost:3000,http://localhost:5173
```

## 🏗️ Development Guidelines

### Adding New Endpoints
1. Add the endpoint to the appropriate microservice
2. Update the API Gateway routing if needed
3. Add client-side service method
4. Update this documentation

### Service Communication
- Services communicate through the API Gateway
- Each service authenticates requests via shared JWT verification
- Database connections are pooled per service

### Scaling Considerations
- Each service can be scaled independently
- Database connection pooling prevents connection exhaustion
- Redis can be used for shared session storage
- Services are stateless and horizontally scalable

## 🐞 Troubleshooting

### Common Issues

1. **Service won't start**
   - Check if port is already in use: `lsof -i :3001`
   - Verify database connection
   - Check logs in `logs/` directory

2. **Database connection errors**
   - Ensure PostgreSQL is running: `docker ps`
   - Check connection string
   - Verify user permissions

3. **API Gateway routing issues**
   - Check service health endpoints
   - Verify proxy configuration
   - Check CORS settings

### Debug Commands
```bash
# Check which services are running
lsof -i :3001-3006,3080

# View service logs
tail -f logs/auth-service.log

# Test individual service
curl http://localhost:3001/health

# Test API Gateway
curl http://localhost:3080/health
```

## 🚀 Migration from Monolithic

This microservices architecture **replaces** the previous monolithic `server-full.js`. The benefits include:

- ✅ **Proper separation of concerns**
- ✅ **Independent scaling**
- ✅ **Better fault tolerance**
- ✅ **Easier maintenance**
- ✅ **Production-ready architecture**
- ✅ **Docker support**
- ✅ **No more Supabase dependencies**

All existing API contracts remain the same, so the frontend requires minimal changes (just updating the base URL to point to the gateway).

---

**🎉 FlowTicket Enterprise is now running on a production-ready microservices architecture!**
