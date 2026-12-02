# 🔐 SIEM Integration Guide - Security Information and Event Management

## Overview

**SIEM (Security Information and Event Management)** provides real-time security monitoring, threat detection, audit trails, and compliance reporting for your Flow Ticket Verse system.

---

## ✅ What You Get with SIEM

### **Security Monitoring:**
- 🔒 **Authentication tracking** - Brute force detection, failed login monitoring
- 🛡️ **Threat detection** - SQL injection, XSS, unauthorized access
- 📋 **Audit trails** - Data access, modifications, exports (GDPR compliance)
- 🚨 **Real-time alerts** - Critical security events trigger immediate notifications
- 📊 **Security dashboards** - Visual security posture monitoring

---

## 🚀 Quick Start

### **1. Add SIEM to Your Service**

```javascript
// In any microservice (e.g., auth-service/server.cjs)
const { 
  setupSIEM, 
  securityMiddleware, 
  trackAuthAttempt,
  auditDataOperation,
  SECURITY_EVENTS,
  logSecurityEvent
} = require('../../shared/siem');
const logger = require('../../shared/logger');

// Initialize SIEM
setupSIEM({ logger });

// Add security middleware to Express app
app.use(securityMiddleware());

// Rest of your routes...
```

---

## 📊 Security Event Types

### **Authentication & Authorization (30+ events)**

| Event | When to Log | Severity |
|-------|-------------|----------|
| `LOGIN_SUCCESS` | User successfully logs in | INFO |
| `LOGIN_FAILURE` | Invalid credentials | MEDIUM |
| `BRUTE_FORCE_DETECTED` | 5+ failed attempts in 15 min | CRITICAL |
| `ACCESS_DENIED` | User tries to access forbidden resource | HIGH |
| `TOKEN_EXPIRED` | JWT token expired | LOW |
| `PERMISSION_CHANGED` | User role/permissions modified | HIGH |

### **Threat Detection**

| Event | Detection Method | Action |
|-------|------------------|--------|
| `SQL_INJECTION_ATTEMPT` | Pattern matching (UNION, DROP, etc.) | Block request, log IP |
| `XSS_ATTEMPT` | Script tags, javascript:, onclick | Sanitize input, alert |
| `RATE_LIMIT_EXCEEDED` | >100 requests/min | Throttle, block |
| `SUSPICIOUS_PATTERN` | Unusual access patterns | Investigate |

### **Audit Trail (Compliance)**

| Event | What to Track | Use Case |
|-------|---------------|----------|
| `DATA_CREATED` | Record creation (who, what, when) | Compliance audit |
| `DATA_UPDATED` | Record modifications | Change tracking |
| `DATA_DELETED` | Record deletion | Accountability |
| `DATA_EXPORTED` | Data export operations | GDPR compliance |
| `GDPR_DATA_REQUEST` | Personal data access request | Legal requirement |

---

## 🔧 Integration Examples

### **Example 1: Track Authentication**

```javascript
// auth-service/server.cjs
const { trackAuthAttempt, SECURITY_EVENTS } = require('../../shared/siem');

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const ip = req.ip || req.headers['x-forwarded-for'];
  
  try {
    // Validate credentials
    const user = await validateCredentials(email, password);
    
    if (!user) {
      // Track failed attempt
      const result = await trackAuthAttempt(email, false, ip, {
        reason: 'Invalid credentials',
        userAgent: req.headers['user-agent']
      });
      
      // Check if brute force detected
      if (result.blocked) {
        return res.status(429).json({
          success: false,
          message: 'Too many failed attempts. Please try again in 15 minutes.',
          securityEvent: 'BRUTE_FORCE_DETECTED'
        });
      }
      
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid credentials' 
      });
    }
    
    // Track successful login
    await trackAuthAttempt(email, true, ip, {
      userId: user.id,
      tenantId: user.tenantId,
      userAgent: req.headers['user-agent']
    });
    
    // Generate token and respond
    const token = generateToken(user);
    res.json({ success: true, token });
    
  } catch (error) {
    logger.error('Login error', { error: error.message, email });
    res.status(500).json({ success: false, message: 'Server error' });
  }
});
```

---

### **Example 2: Audit Data Operations**

```javascript
// ticket-service/server.cjs
const { auditDataOperation, SECURITY_EVENTS } = require('../../shared/siem');

// Create ticket with audit trail
app.post('/api/tickets', authenticateToken, async (req, res) => {
  try {
    const ticketData = req.body;
    const user = req.user;
    
    // Create ticket
    const result = await pool.query(
      'INSERT INTO tickets (id, title, description, tenant_id, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [generateId(), ticketData.title, ticketData.description, user.tenantId, user.userId]
    );
    
    const ticket = result.rows[0];
    
    // Audit trail
    await auditDataOperation(
      'tickets',
      'CREATE',
      ticket.id,
      null,        // no old data
      ticket,      // new data
      {
        userId: user.userId,
        tenantId: user.tenantId,
        ip: req.ip
      }
    );
    
    res.json({ success: true, ticket });
  } catch (error) {
    logger.error('Ticket creation error', { error: error.message });
    res.status(500).json({ success: false });
  }
});

// Update ticket with audit trail
app.put('/api/tickets/:id', authenticateToken, async (req, res) => {
  try {
    const ticketId = req.params.id;
    const updates = req.body;
    const user = req.user;
    
    // Get old data
    const oldTicket = await pool.query(
      'SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, user.tenantId]
    );
    
    if (oldTicket.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }
    
    // Update ticket
    const result = await pool.query(
      'UPDATE tickets SET status = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3 RETURNING *',
      [updates.status, ticketId, user.tenantId]
    );
    
    const newTicket = result.rows[0];
    
    // Audit trail (shows what changed)
    await auditDataOperation(
      'tickets',
      'UPDATE',
      ticketId,
      oldTicket.rows[0],  // old data
      newTicket,          // new data
      {
        userId: user.userId,
        tenantId: user.tenantId,
        ip: req.ip,
        changes: {
          status: {
            from: oldTicket.rows[0].status,
            to: newTicket.status
          }
        }
      }
    );
    
    res.json({ success: true, ticket: newTicket });
  } catch (error) {
    logger.error('Ticket update error', { error: error.message });
    res.status(500).json({ success: false });
  }
});

// Delete ticket with audit trail
app.delete('/api/tickets/:id', authenticateToken, requireRole(['tenant_admin']), async (req, res) => {
  try {
    const ticketId = req.params.id;
    const user = req.user;
    
    // Get ticket before deletion
    const ticket = await pool.query(
      'SELECT * FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, user.tenantId]
    );
    
    if (ticket.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Ticket not found' });
    }
    
    // Delete ticket
    await pool.query(
      'DELETE FROM tickets WHERE id = $1 AND tenant_id = $2',
      [ticketId, user.tenantId]
    );
    
    // Audit trail (CRITICAL - must track deletions!)
    await auditDataOperation(
      'tickets',
      'DELETE',
      ticketId,
      ticket.rows[0],  // old data (what was deleted)
      null,            // no new data
      {
        userId: user.userId,
        tenantId: user.tenantId,
        ip: req.ip,
        reason: req.body.reason || 'No reason provided'
      }
    );
    
    res.json({ success: true, message: 'Ticket deleted' });
  } catch (error) {
    logger.error('Ticket deletion error', { error: error.message });
    res.status(500).json({ success: false });
  }
});
```

---

### **Example 3: Input Validation & Threat Detection**

```javascript
// api-gateway/server.js
const { detectSQLInjection, detectXSS, logSecurityEvent, SECURITY_EVENTS } = require('../shared/siem');

// Middleware to validate all inputs
app.use((req, res, next) => {
  // Check query parameters
  for (const [key, value] of Object.entries(req.query || {})) {
    if (detectSQLInjection(value)) {
      logSecurityEvent(SECURITY_EVENTS.SQL_INJECTION_ATTEMPT, {
        parameter: key,
        value: value.substring(0, 100), // truncate for logging
        path: req.path,
        method: req.method
      }, req);
      
      return res.status(400).json({
        success: false,
        message: 'Invalid input detected',
        code: 'SECURITY_VIOLATION'
      });
    }
    
    if (detectXSS(value)) {
      logSecurityEvent(SECURITY_EVENTS.XSS_ATTEMPT, {
        parameter: key,
        value: value.substring(0, 100),
        path: req.path,
        method: req.method
      }, req);
      
      return res.status(400).json({
        success: false,
        message: 'Invalid input detected',
        code: 'SECURITY_VIOLATION'
      });
    }
  }
  
  // Check body parameters
  if (req.body) {
    const bodyStr = JSON.stringify(req.body);
    if (detectSQLInjection(bodyStr)) {
      logSecurityEvent(SECURITY_EVENTS.SQL_INJECTION_ATTEMPT, {
        body: bodyStr.substring(0, 200),
        path: req.path
      }, req);
      return res.status(400).json({ success: false, message: 'Invalid input' });
    }
  }
  
  next();
});
```

---

### **Example 4: Track Permission Changes**

```javascript
// user-service/server.cjs
const { logSecurityEvent, SECURITY_EVENTS } = require('../../shared/siem');

app.put('/api/users/:id/role', authenticateToken, requireRole(['tenant_admin']), async (req, res) => {
  try {
    const userId = req.params.id;
    const { newRole } = req.body;
    const adminUser = req.user;
    
    // Get current role
    const user = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
    const oldRole = user.rows[0].role;
    
    // Update role
    await pool.query('UPDATE users SET role = $1 WHERE id = $2', [newRole, userId]);
    
    // Log security event (CRITICAL!)
    logSecurityEvent(SECURITY_EVENTS.PERMISSION_CHANGED, {
      targetUserId: userId,
      targetUserEmail: user.rows[0].email,
      oldRole,
      newRole,
      changedBy: adminUser.userId,
      changedByEmail: adminUser.email,
      reason: req.body.reason || 'No reason provided'
    }, req, 'HIGH');
    
    res.json({ success: true, message: 'Role updated' });
  } catch (error) {
    logger.error('Role update error', { error: error.message });
    res.status(500).json({ success: false });
  }
});
```

---

### **Example 5: Track Data Exports (GDPR)**

```javascript
// reports-service/server.cjs
const { logSecurityEvent, SECURITY_EVENTS } = require('../../shared/siem');

app.get('/api/reports/export', authenticateToken, async (req, res) => {
  try {
    const user = req.user;
    const { format, dateRange } = req.query;
    
    // Generate report
    const data = await generateReport(user.tenantId, dateRange);
    
    // Log data export (GDPR requirement!)
    logSecurityEvent(SECURITY_EVENTS.DATA_EXPORTED, {
      dataType: 'tickets_report',
      recordCount: data.length,
      format: format,
      dateRange: dateRange,
      exportedBy: user.email,
      userId: user.userId,
      tenantId: user.tenantId,
      purpose: req.query.purpose || 'Not specified'
    }, req, 'MEDIUM');
    
    // Send file
    res.setHeader('Content-Type', `application/${format}`);
    res.setHeader('Content-Disposition', `attachment; filename=report.${format}`);
    res.send(data);
    
  } catch (error) {
    logger.error('Export error', { error: error.message });
    res.status(500).json({ success: false });
  }
});
```

---

## 📊 Security Dashboards

### **Create Grafana SIEM Dashboard:**

```bash
# Dashboard Panels:

# Row 1: Authentication Security
├─ Failed Login Attempts (Last 24h)
│  Query: {service="auth-service"} |= "LOGIN_FAILURE" | json
│  
├─ Brute Force Attempts
│  Query: {service="auth-service"} |= "BRUTE_FORCE_DETECTED" | json
│  
└─ Active Sessions by User
   Query: auth_active_sessions

# Row 2: Threat Detection
├─ SQL Injection Attempts
│  Query: {job="flowticket"} |= "SQL_INJECTION_ATTEMPT" | json
│  
├─ XSS Attempts
│  Query: {job="flowticket"} |= "XSS_ATTEMPT" | json
│  
└─ Rate Limit Violations
   Query: rate({job="flowticket"} |= "RATE_LIMIT_EXCEEDED" [5m])

# Row 3: Audit Trail
├─ Data Modifications (Last Hour)
│  Query: {job="flowticket"} |= "DATA_UPDATED" or "DATA_DELETED" | json
│  
├─ Data Exports
│  Query: {job="flowticket"} |= "DATA_EXPORTED" | json
│  
└─ Permission Changes
   Query: {job="flowticket"} |= "PERMISSION_CHANGED" | json

# Row 4: Compliance
├─ GDPR Data Access Requests
│  Query: {job="flowticket"} |= "GDPR_DATA_REQUEST" | json
│  
├─ Sensitive Data Access
│  Query: {job="flowticket"} |= "SENSITIVE_DATA_ACCESSED" | json
│  
└─ Policy Violations
   Query: {job="flowticket"} |= "POLICY_VIOLATION" | json
```

---

## 🚨 Alert Rules

### **Prometheus Alerts for Security:**

```yaml
# Add to backend-ex/monitoring/prometheus/rules/security-alerts.yml

groups:
  - name: security_alerts
    interval: 30s
    rules:
      - alert: BruteForceAttack
        expr: rate({service="auth-service"} |= "BRUTE_FORCE_DETECTED" [5m]) > 0
        for: 1m
        labels:
          severity: critical
          category: security
        annotations:
          summary: "Brute force attack detected"
          description: "Multiple failed login attempts detected from same IP"
          
      - alert: SQLInjectionAttempt
        expr: rate({job="flowticket"} |= "SQL_INJECTION_ATTEMPT" [5m]) > 0
        for: 1m
        labels:
          severity: critical
          category: security
        annotations:
          summary: "SQL injection attempt detected"
          description: "Malicious SQL patterns detected in user input"
          
      - alert: HighFailedLoginRate
        expr: rate({service="auth-service"} |= "LOGIN_FAILURE" [5m]) > 0.5
        for: 5m
        labels:
          severity: warning
          category: security
        annotations:
          summary: "High failed login rate"
          description: "Unusual number of failed login attempts"
          
      - alert: UnauthorizedDataExport
        expr: rate({job="flowticket"} |= "DATA_EXPORTED" [5m]) > 1
        for: 2m
        labels:
          severity: high
          category: compliance
        annotations:
          summary: "Frequent data exports detected"
          description: "Unusual data export activity"
          
      - alert: PermissionEscalation
        expr: rate({job="flowticket"} |= "PERMISSION_CHANGED" |= "admin" [10m]) > 0
        for: 1m
        labels:
          severity: critical
          category: security
        annotations:
          summary: "Permission escalation detected"
          description: "User permissions elevated to admin"
```

---

## 🔍 Investigating Security Events

### **Example: Investigating Failed Logins**

```bash
# 1. View failed logins in last hour
tail -f backend-ex/logs/combined.log | grep "LOGIN_FAILURE"

# Output:
# {
#   "level": "warn",
#   "timestamp": "2026-01-02T10:30:15.123Z",
#   "message": "SECURITY_EVENT",
#   "event": "auth.login_failure",
#   "severity": "medium",
#   "details": {
#     "email": "admin@company.com",
#     "ip": "192.168.1.100",
#     "reason": "Invalid password",
#     "userAgent": "Mozilla/5.0..."
#   }
# }

# 2. Check if brute force detected
tail -f backend-ex/logs/combined.log | grep "BRUTE_FORCE_DETECTED"

# Output:
# {
#   "level": "error",
#   "timestamp": "2026-01-02T10:35:42.456Z",
#   "message": "SECURITY_EVENT",
#   "event": "threat.brute_force",
#   "severity": "critical",
#   "details": {
#     "email": "admin@company.com",
#     "ip": "192.168.1.100",
#     "failedAttempts": 5,
#     "timeWindow": "15 minutes",
#     "action": "Account temporarily blocked"
#   }
# }

# 3. View all events from this IP
tail -f backend-ex/logs/combined.log | grep "192.168.1.100"

# 4. Take action: Block IP in API Gateway
# Add to rate limiter or firewall
```

---

## 📋 Compliance Reports

### **Generate GDPR Audit Report:**

```javascript
// scripts/generate-gdpr-report.js
const fs = require('fs');
const readline = require('readline');

async function generateGDPRReport(startDate, endDate) {
  const logFile = 'backend-ex/logs/combined.log';
  const fileStream = fs.createReadStream(logFile);
  const rl = readline.createInterface({ input: fileStream });
  
  const report = {
    dataAccessRequests: [],
    dataExports: [],
    dataModifications: [],
    dataDeletions: []
  };
  
  for await (const line of rl) {
    try {
      const log = JSON.parse(line);
      const logDate = new Date(log.timestamp);
      
      if (logDate >= startDate && logDate <= endDate) {
        if (log.message === 'SECURITY_EVENT') {
          switch (log.event) {
            case 'compliance.gdpr_data_request':
              report.dataAccessRequests.push(log);
              break;
            case 'audit.data_exported':
              report.dataExports.push(log);
              break;
            case 'audit.data_updated':
              report.dataModifications.push(log);
              break;
            case 'audit.data_deleted':
              report.dataDeletions.push(log);
              break;
          }
        }
      }
    } catch (e) {
      // Skip invalid JSON lines
    }
  }
  
  return report;
}

// Run report
const startDate = new Date('2026-01-01');
const endDate = new Date('2026-01-31');

generateGDPRReport(startDate, endDate).then(report => {
  console.log('GDPR Compliance Report');
  console.log('======================');
  console.log(`Period: ${startDate.toISOString()} to ${endDate.toISOString()}`);
  console.log(`\nData Access Requests: ${report.dataAccessRequests.length}`);
  console.log(`Data Exports: ${report.dataExports.length}`);
  console.log(`Data Modifications: ${report.dataModifications.length}`);
  console.log(`Data Deletions: ${report.dataDeletions.length}`);
  
  // Write detailed report to file
  fs.writeFileSync(
    'gdpr-report.json',
    JSON.stringify(report, null, 2)
  );
  console.log('\nDetailed report saved to: gdpr-report.json');
});
```

---

## 🎯 Best Practices

### **DO:**
✅ Log all authentication events (success and failure)  
✅ Track data modifications (create, update, delete)  
✅ Monitor for suspicious patterns (unusual times, locations)  
✅ Set severity levels appropriately (CRITICAL for threats)  
✅ Include context (user, IP, user agent, tenant)  
✅ Rotate security logs regularly  
✅ Review security dashboards daily  
✅ Test brute force detection  

### **DON'T:**
❌ Log passwords or sensitive data  
❌ Ignore security alerts  
❌ Skip audit trails for deletions  
❌ Disable security middleware in production  
❌ Share security logs publicly  
❌ Forget to track data exports (GDPR requirement)  

---

## 🚀 Integration Checklist

**For Each Microservice:**

- [ ] Add `const siem = require('../../shared/siem')`
- [ ] Add `app.use(securityMiddleware())`
- [ ] Replace login logic with `trackAuthAttempt()`
- [ ] Add `auditDataOperation()` to CRUD operations
- [ ] Log permission changes with `logSecurityEvent()`
- [ ] Track data exports
- [ ] Validate inputs with `detectSQLInjection()` and `detectXSS()`
- [ ] Set up security alerts in Prometheus
- [ ] Create Grafana SIEM dashboard
- [ ] Test brute force detection
- [ ] Document security procedures

---

## 📞 Support

**Need Help?**
- Check logs: `tail -f backend-ex/logs/combined.log | grep SECURITY_EVENT`
- View security metrics: `http://localhost:9090`
- Security dashboard: `http://localhost:3000`
- Documentation: `docs/OBSERVABILITY_MONITORING_GUIDE.md`

**Your system now has enterprise-grade security monitoring! 🔐**
