# 👥 Flow Ticket Verse - User Guide & System Administration

## 📋 Table of Contents
1. [User Guide](#-user-guide)
2. [Administrator Guide](#-administrator-guide)
3. [Tenant Management](#-tenant-management)
4. [System Configuration](#-system-configuration)
5. [Troubleshooting](#-troubleshooting)

---

## 👥 User Guide

### Getting Started

#### First Login
1. **Access the System**: Navigate to your organization's Flow Ticket Verse URL
2. **Login**: Use your email and password provided by your administrator
3. **Dashboard Overview**: Familiarize yourself with the main dashboard

#### Dashboard Components
```
┌─────────────────────────────────────────────────────────────────┐
│  🏠 Dashboard - Welcome, John Doe                              │
├─────────────────────────────────────────────────────────────────┤
│  📊 Quick Stats                                                │
│  ┌─────────────┬─────────────┬─────────────┬─────────────┐      │
│  │ Open: 23    │ Assigned: 8 │ Overdue: 2  │ Closed: 156 │      │
│  └─────────────┴─────────────┴─────────────┴─────────────┘      │
│                                                                 │
│  🎫 Recent Tickets                      📈 Performance Chart   │
│  • [HIGH] Server Performance Issue     [Activity Graph]        │
│  • [MED] User Access Request                                   │
│  • [LOW] Feature Enhancement                                   │
│                                                                 │
│  📋 Quick Actions                                              │
│  [+ Create Ticket] [📊 Reports] [📚 Knowledge Base]            │
└─────────────────────────────────────────────────────────────────┘
```

### Ticket Management

#### Creating a Ticket
1. **Click "Create Ticket"** from dashboard or navigation
2. **Fill Required Information**:
   - **Title**: Clear, descriptive title
   - **Description**: Detailed problem description
   - **Priority**: Low, Medium, High, Urgent
   - **Category**: Select appropriate category
   - **Assignee**: Leave blank for auto-assignment or select specific person

3. **Add Attachments** (Optional):
   - Screenshots, logs, documents
   - Maximum 10MB per file
   - Supported formats: Images, PDFs, text files

4. **Custom Fields** (if configured):
   - Department, Cost Center, Asset ID
   - Fill as required by your organization

**Example Ticket Creation:**
```
Title: Email service intermittent failures
Priority: High
Category: Technical Issue
Description: 
Users report intermittent email delivery failures since 2 PM. 
Approximately 30% of emails are not being delivered. 
Error messages indicate SMTP timeout.

Affected Systems: Exchange Server, Outlook clients
Business Impact: Critical - affects customer communication
```

#### Ticket Lifecycle
```
[New] → [Open] → [In Progress] → [Pending] → [Resolved] → [Closed]
   ↓       ↓           ↓            ↓           ↓          ↓
Auto-   Assigned   Work        Customer    Solution   Verified
Created  to Agent  Started     Response    Provided   & Closed
```

#### Managing Your Tickets
1. **View Tickets**: Click "My Tickets" to see assigned tickets
2. **Update Status**: Change status as work progresses
3. **Add Comments**: Communicate with requesters and team
4. **Log Time**: Track time spent (if enabled)
5. **Attach Files**: Add documentation, screenshots

### Advanced Features

#### Using the Knowledge Base
1. **Search Articles**: Use search bar for quick answers
2. **Browse Categories**: Navigate by topic areas
3. **Rate Articles**: Help improve content quality
4. **Suggest Articles**: Recommend new content

#### AI Assistant Features
- **Smart Classification**: Tickets are automatically categorized
- **Response Suggestions**: AI suggests appropriate responses
- **Similar Tickets**: View related historical tickets
- **Resolution Recommendations**: Get suggested solutions

#### Notifications & Alerts
- **Email Notifications**: Receive updates on ticket changes
- **Browser Notifications**: Real-time alerts for urgent tickets
- **Mobile App**: Get notifications on your mobile device (if available)
- **Slack Integration**: Receive updates in team channels

#### Reporting & Analytics
- **Personal Dashboard**: View your performance metrics
- **Team Reports**: See team-wide statistics
- **Custom Reports**: Generate specific reports
- **Export Data**: Download reports in Excel/PDF format

---

## 🔧 Administrator Guide

### System Administration Overview

#### Admin Dashboard
```
┌─────────────────────────────────────────────────────────────────┐
│  🔧 Admin Dashboard - System Overview                          │
├─────────────────────────────────────────────────────────────────┤
│  🚦 System Health                                              │
│  ┌─────────────┬─────────────┬─────────────┬─────────────┐      │
│  │ ✅ Services │ ✅ Database │ ✅ Storage  │ ⚠️ Memory   │      │
│  │ 30/30 Up    │ Healthy     │ 67% Used    │ 89% Used    │      │
│  └─────────────┴─────────────┴─────────────┴─────────────┘      │
│                                                                 │
│  📊 Key Metrics (Last 24h)                                    │
│  • Tickets Created: 247    • Avg Resolution: 4.2h             │
│  • SLA Compliance: 94.7%   • Customer Satisfaction: 4.8/5     │
│  • Active Users: 1,247     • System Uptime: 99.97%            │
│                                                                 │
│  ⚡ Quick Admin Actions                                        │
│  [👥 Users] [🏢 Tenants] [⚙️ Config] [📊 Reports] [🔒 Security]│
└─────────────────────────────────────────────────────────────────┘
```

### User Management

#### Creating Users
1. **Navigate to Users Section**
2. **Click "Add User"**
3. **Fill User Details**:
   ```
   Email: john.doe@company.com
   First Name: John
   Last Name: Doe
   Role: Agent | Admin | Manager | User
   Department: IT Support
   Team: L1 Support Team
   ```
4. **Set Permissions**:
   - Ticket Management: Read, Write, Delete
   - User Management: Read, Write (Admin only)
   - Reports: Access, Export
   - Configuration: View, Modify (Admin only)

#### Role-Based Access Control
```
Roles and Permissions Matrix:

Permission          | User | Agent | Manager | Admin | Global Admin
--------------------|------|-------|---------|-------|-------------
Create Tickets      |  ✅  |   ✅   |    ✅    |   ✅   |     ✅
View All Tickets    |  ❌  |   ✅   |    ✅    |   ✅   |     ✅
Modify Tickets      |  ❌  |   ✅   |    ✅    |   ✅   |     ✅
Delete Tickets      |  ❌  |   ❌   |    ✅    |   ✅   |     ✅
User Management     |  ❌  |   ❌   |    ❌    |   ✅   |     ✅
System Config       |  ❌  |   ❌   |    ❌    |   ✅   |     ✅
Cross-Tenant Access |  ❌  |   ❌   |    ❌    |   ❌   |     ✅
```

#### Bulk User Operations
```bash
# CSV Import Template
Email,FirstName,LastName,Role,Department,Team
john.doe@company.com,John,Doe,agent,IT,L1 Support
jane.smith@company.com,Jane,Smith,manager,IT,Management
```

### Workflow Configuration

#### Creating Automated Workflows
1. **Access Workflow Builder**
2. **Define Trigger Conditions**:
   ```
   When: Ticket Created
   Conditions:
   - Priority equals "High"
   - Category contains "Security"
   ```

3. **Configure Actions**:
   ```
   Actions:
   1. Assign to: Security Team
   2. Set Status: In Progress
   3. Send Notification: Email + Slack
   4. Create Incident: In ITSM system
   5. Escalate After: 2 hours if no response
   ```

#### Example Workflows

**High Priority Auto-Assignment**
```yaml
name: "High Priority Auto-Assignment"
trigger:
  event: ticket_created
  conditions:
    - field: priority
      operator: equals
      value: high
actions:
  - type: assign
    target: senior_agents_pool
  - type: notify
    channels: [email, slack]
    message: "High priority ticket requires immediate attention"
  - type: set_field
    field: status
    value: in_progress
```

**SLA Breach Prevention**
```yaml
name: "SLA Breach Prevention"
trigger:
  event: sla_warning
  conditions:
    - field: time_remaining
      operator: less_than
      value: 1_hour
actions:
  - type: escalate
    target: manager
  - type: notify
    channels: [email, teams]
    priority: urgent
  - type: add_comment
    text: "Automated escalation due to SLA risk"
```

### Custom Fields Configuration

#### Creating Custom Fields
1. **Navigate to Configuration > Custom Fields**
2. **Click "Add Custom Field"**
3. **Configure Field Properties**:
   ```
   Field Name: Asset ID
   Field Type: Text Input
   Required: Yes
   Validation: Alphanumeric, 8 characters
   Category: Hardware Issues
   
   Options (for dropdowns):
   - Server
   - Workstation  
   - Network Equipment
   - Mobile Device
   ```

#### Field Types Available
- **Text Input**: Single line text
- **Text Area**: Multi-line text
- **Dropdown**: Single selection
- **Multi-Select**: Multiple selections
- **Number**: Numeric input with validation
- **Date/Time**: Date picker
- **Checkbox**: Boolean field
- **File Upload**: Attachment field
- **User Selector**: Choose from user list
- **Lookup**: Reference other entities

### Notification Configuration

#### Email Templates
```html
<!-- Ticket Assignment Template -->
<h2>New Ticket Assigned</h2>
<p>Hello {{assignee_name}},</p>
<p>A new ticket has been assigned to you:</p>

<div style="border: 1px solid #ccc; padding: 15px; margin: 10px 0;">
  <h3>{{ticket_title}}</h3>
  <p><strong>ID:</strong> {{ticket_id}}</p>
  <p><strong>Priority:</strong> {{priority}}</p>
  <p><strong>Reporter:</strong> {{reporter_name}}</p>
  <p><strong>Description:</strong></p>
  <p>{{ticket_description}}</p>
</div>

<p><a href="{{ticket_url}}" style="background: #007bff; color: white; padding: 10px 20px; text-decoration: none;">View Ticket</a></p>
```

#### Slack Integration
```json
{
  "webhook_url": "https://hooks.slack.com/services/...",
  "channel": "#support-tickets",
  "templates": {
    "ticket_created": {
      "text": "🎫 New ticket created by {{reporter_name}}",
      "attachments": [
        {
          "color": "{{priority_color}}",
          "fields": [
            {"title": "Title", "value": "{{ticket_title}}", "short": false},
            {"title": "Priority", "value": "{{priority}}", "short": true},
            {"title": "Category", "value": "{{category}}", "short": true}
          ],
          "actions": [
            {
              "type": "button",
              "text": "View Ticket",
              "url": "{{ticket_url}}"
            }
          ]
        }
      ]
    }
  }
}
```

---

## 🏢 Tenant Management

### Multi-Tenant Architecture

#### Tenant Isolation
Each tenant operates in complete isolation:
- **Data Separation**: Row-level security in database
- **User Separation**: Users can only access their tenant
- **Configuration Isolation**: Settings per tenant
- **Resource Limits**: Configurable per tenant

#### Creating New Tenants
1. **Global Admin Access Required**
2. **Navigate to Tenant Management**
3. **Click "Create Tenant"**
4. **Configure Tenant Settings**:
   ```
   Tenant Name: Acme Corporation
   Domain: acme.com
   Plan: Enterprise
   
   Limits:
   - Max Users: 500
   - Max Storage: 100GB
   - API Calls/hour: 10,000
   
   Features:
   - SSO Integration: Enabled
   - Custom Branding: Enabled
   - Advanced Analytics: Enabled
   - AI Features: Enabled
   ```

#### Tenant Configuration Options
```yaml
tenant_settings:
  branding:
    logo_url: "https://company.com/logo.png"
    primary_color: "#1a73e8"
    company_name: "Acme Corporation"
    
  features:
    ai_assistant: true
    advanced_analytics: true
    custom_fields: true
    workflow_automation: true
    sla_management: true
    
  integrations:
    sso_provider: "okta"
    slack_workspace: "acme-corp"
    jira_instance: "acme.atlassian.net"
    
  limits:
    max_users: 500
    storage_gb: 100
    api_calls_per_hour: 10000
    max_tickets_per_month: 50000
```

### Global Admin Features

#### Cross-Tenant Operations
- **View All Tenants**: Monitor all tenant activities
- **Resource Usage**: Track usage across tenants
- **System Maintenance**: Perform system-wide operations
- **Billing Management**: Track usage for billing
- **Support Operations**: Access any tenant for support

#### Tenant Switching
```javascript
// Global admin can switch tenant context
const switchTenant = async (targetTenantId) => {
  // Verify global admin permissions
  if (!user.isGlobalAdmin) {
    throw new Error('Access denied');
  }
  
  // Switch context
  req.headers['x-tenant-id'] = targetTenantId;
  
  // Log the switch for audit
  auditLog.record({
    action: 'tenant_switch',
    globalAdmin: user.id,
    targetTenant: targetTenantId,
    timestamp: new Date()
  });
};
```

---

## ⚙️ System Configuration

### Environment Configuration

#### Production Environment Variables
```bash
# Application
NODE_ENV=production
PORT=3080
API_VERSION=v1

# Database
DATABASE_URL=postgresql://user:pass@host:5432/flowticket
DB_POOL_SIZE=20
DB_TIMEOUT=30000

# Redis
REDIS_URL=redis://host:6379
REDIS_PASSWORD=secure_password
REDIS_DB=0

# Security
JWT_SECRET=256-bit-secret-key
JWT_EXPIRES_IN=24h
ENCRYPTION_KEY=32-character-key
CORS_ORIGIN=https://your-domain.com

# File Storage
AWS_REGION=us-east-1
S3_BUCKET=flowticket-files
MAX_FILE_SIZE=10485760

# Email
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=notifications@company.com
SMTP_PASSWORD=app_password

# Monitoring
SENTRY_DSN=https://your-sentry-dsn
NEW_RELIC_LICENSE_KEY=your-license
LOG_LEVEL=info

# AI Services
OPENAI_API_KEY=sk-your-openai-key
CLAUDE_API_KEY=your-claude-key
```

### System Limits & Quotas
```yaml
default_limits:
  api_rate_limit:
    requests_per_minute: 1000
    burst_limit: 100
    
  file_uploads:
    max_file_size: 10MB
    allowed_types: [jpg, png, pdf, txt, docx]
    max_files_per_ticket: 10
    
  ticket_limits:
    max_title_length: 500
    max_description_length: 10000
    max_comments_per_ticket: 1000
    
  user_limits:
    max_users_per_tenant: 1000
    max_teams_per_tenant: 50
    max_custom_fields: 100
```

### Backup Configuration
```yaml
backup_strategy:
  database:
    frequency: daily
    retention: 30_days
    compression: gzip
    encryption: enabled
    
  files:
    frequency: hourly
    retention: 7_days
    destination: s3://backups-bucket
    
  configuration:
    frequency: on_change
    retention: unlimited
    version_control: git
```

---

## 🔍 Troubleshooting

### Common Issues & Solutions

#### Authentication Issues
**Problem**: Users cannot log in
```bash
# Check auth service status
curl http://localhost:3001/health

# Check database connection
psql -h localhost -U flowticket -d flowticket -c "SELECT NOW();"

# Verify JWT secret is set
echo $JWT_SECRET

# Check user exists and is active
SELECT email, active, locked FROM users WHERE email = 'user@company.com';
```

**Problem**: Token expires too quickly
```javascript
// Adjust JWT expiration in auth service
const tokenOptions = {
  expiresIn: process.env.JWT_EXPIRES_IN || '24h', // Increase as needed
  issuer: 'flowticket',
  audience: 'flowticket-users'
};
```

#### Performance Issues
**Problem**: Slow response times
```bash
# Check service memory usage
pm2 list
pm2 monit

# Check database performance
SELECT query, mean_time, calls 
FROM pg_stat_statements 
ORDER BY mean_time DESC 
LIMIT 10;

# Check Redis cache hit ratio
redis-cli info stats | grep hit
```

**Problem**: High memory usage
```bash
# Restart services with memory issues
pm2 restart high-memory-service

# Check for memory leaks
node --inspect server.js
# Use Chrome DevTools to analyze memory

# Optimize database queries
EXPLAIN ANALYZE SELECT * FROM tickets WHERE tenant_id = 'xxx';
```

#### Database Issues
**Problem**: Connection pool exhausted
```javascript
// Increase pool size in database configuration
const pool = new Pool({
  max: 30, // Increase from default 20
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000, // Increase timeout
});
```

**Problem**: Slow queries
```sql
-- Enable query logging
ALTER SYSTEM SET log_min_duration_statement = 1000; -- Log queries > 1s
SELECT pg_reload_conf();

-- Analyze slow queries
SELECT query, mean_time, calls, total_time
FROM pg_stat_statements 
WHERE mean_time > 1000 
ORDER BY mean_time DESC;

-- Add missing indexes
CREATE INDEX CONCURRENTLY idx_tickets_tenant_created 
ON tickets(tenant_id, created_at);
```

### Monitoring & Alerting

#### Health Check Endpoints
```bash
# Service health checks
curl http://localhost:3001/health  # Auth service
curl http://localhost:3002/health  # Ticket service
curl http://localhost:3003/health  # Analytics service

# Database health
curl http://localhost:3080/api/system/health/database

# Redis health  
curl http://localhost:3080/api/system/health/cache
```

#### Log Analysis
```bash
# View service logs
pm2 logs ticket-service --lines 100

# Search for errors
pm2 logs | grep ERROR

# Monitor real-time logs
pm2 logs --follow

# Application logs location
/var/log/flowticket/
├── application.log
├── error.log
├── access.log
└── audit.log
```

#### Performance Monitoring
```bash
# System resources
htop
iostat -x 1
free -h

# Service metrics
curl http://localhost:3080/metrics

# Database monitoring
SELECT * FROM pg_stat_activity;
SELECT * FROM pg_stat_database;
```

### Emergency Procedures

#### Service Recovery
```bash
# Complete system restart
pm2 restart ecosystem.config.cjs

# Database failover (if replica available)
pg_promote /var/lib/postgresql/data

# Redis failover
redis-cli SLAVEOF NO ONE

# Clear all caches
redis-cli FLUSHALL
```

#### Data Recovery
```bash
# Restore database from backup
pg_restore -h localhost -U flowticket -d flowticket backup.dump

# Restore specific table
pg_restore -h localhost -U flowticket -d flowticket -t tickets backup.dump

# Point-in-time recovery
pg_basebackup + WAL replay to specific timestamp
```

### Support Contacts
- **Technical Support**: the project issue tracker
- **Emergency Hotline**: +1-800-FLOWTIC
- **Documentation**: docs.flowticketverse.com
- **Community Forum**: community.flowticketverse.com

---

**User Guide Version:** 1.0  
**Last Updated:** October 1, 2025  
**For System Version:** Flow Ticket Verse v1.0