# 📋 SLA Management Guide - Flow Ticket Verse

> **Current behavior** (business hours, holidays, pausing while a ticket waits, how first response and breaches are decided) is described in [SLA_AND_REPORTS.md](./SLA_AND_REPORTS.md). Where this older guide differs, that document is correct.

## Overview

The SLA (Service Level Agreement) Management system in Flow Ticket Verse provides **fully automated** monitoring and breach detection for ticket response and resolution times. The system operates autonomously with no manual intervention required.

---

## 🔄 Automated Background Jobs

### 1. SLA Breach Checker (Every 5 Minutes)

**Schedule**: Runs automatically every 5 minutes  
**Function**: `checkSLABreaches()`  
**Service**: `sla-service` (Port 3016)

#### What It Does:
- ✅ Scans all active (non-closed/non-resolved) tickets
- ✅ Matches tickets to SLA policies by priority level
- ✅ Calculates elapsed time since ticket creation
- ✅ Detects breached tickets (exceeded time limits)
- ✅ Identifies at-risk tickets (>80% time consumed)
- ✅ Sends automatic notifications to assigned agents
- ✅ Escalates tickets if escalation policy enabled
- ✅ Records breach events in database

#### Breach Detection Criteria:

| Breach Type | Detection Logic |
|------------|----------------|
| **First Response Breach** | Ticket has no first response AND elapsed time > first_response_time |
| **Resolution Breach** | Ticket not resolved AND elapsed time > resolution_time |
| **Approaching Breach** | 80% < elapsed time < 100% of resolution_time |

#### Example Breach Detection:

```javascript
// Critical Priority SLA Policy
{
  priority: 'critical',
  first_response_time: 15,  // 15 minutes
  resolution_time: 240       // 4 hours
}

// Ticket created at 10:00 AM
// Current time: 10:20 AM (20 minutes elapsed)

// Result: First Response BREACHED (15 min limit exceeded)
// Action: Send notification to assigned agent
```

---

### 2. Daily SLA Report Generator (6:00 AM)

**Schedule**: Runs daily at 6:00 AM  
**Function**: `generateDailySLAReport()`

#### What It Does:
- ✅ Calculates SLA compliance for last 24 hours
- ✅ Metrics per policy:
  - Total tickets handled
  - First response met count
  - Resolution met count
  - Overall compliance percentage
- ✅ Logs reports to console for monitoring
- ✅ Provides historical trend data

#### Sample Report Output:

```
📊 Generating daily SLA compliance report...
📈 Critical Priority SLA: 85% SLA Compliance (6 tickets)
📈 High Priority SLA: 92% SLA Compliance (31 tickets)
📈 Medium Priority SLA: 78% SLA Compliance (22 tickets)
📈 Low Priority SLA: 100% SLA Compliance (4 tickets)
✅ Daily SLA report generated
```

---

### 3. Initial Breach Check (On Service Startup)

**Trigger**: 10 seconds after SLA service starts  
**Purpose**: Catch any breaches that occurred during service downtime

```javascript
// Runs automatically when service starts
setTimeout(checkSLABreaches, 10000);
```

---

## 📊 SLA Policies Configuration

### Policy Structure

Each SLA policy defines time limits for ticket handling:

| Field | Type | Description | Example |
|-------|------|-------------|---------|
| `priority` | string | Ticket priority level | 'critical', 'high', 'medium', 'low' |
| `first_response_time` | integer | Minutes for first agent response | 15 |
| `response_time` | integer | Minutes for ongoing responses | 30 |
| `resolution_time` | integer | Minutes to resolve ticket | 240 |
| `business_hours_only` | boolean | Count only business hours | false |
| `escalation_enabled` | boolean | Auto-escalate on breach | true |
| `escalation_time` | integer | Minutes before escalation | 120 |

### Example Policies (Included by Default)

#### Critical Priority
```json
{
  "name": "Critical Priority SLA",
  "priority": "critical",
  "first_response_time": 15,
  "response_time": 30,
  "resolution_time": 240,
  "business_hours_only": false,
  "escalation_enabled": true,
  "escalation_time": 120
}
```

#### High Priority
```json
{
  "name": "High Priority SLA",
  "priority": "high",
  "first_response_time": 60,
  "response_time": 120,
  "resolution_time": 480,
  "business_hours_only": false,
  "escalation_enabled": true,
  "escalation_time": 240
}
```

#### Medium Priority
```json
{
  "name": "Medium Priority SLA",
  "priority": "medium",
  "first_response_time": 240,
  "response_time": 480,
  "resolution_time": 1440,
  "business_hours_only": true,
  "escalation_enabled": true,
  "escalation_time": 720
}
```

#### Low Priority
```json
{
  "name": "Low Priority SLA",
  "priority": "low",
  "first_response_time": 480,
  "response_time": 960,
  "resolution_time": 2880,
  "business_hours_only": true,
  "escalation_enabled": false
}
```

---

## 🕐 Business Hours Configuration

### How Business Hours Work

When `business_hours_only = true`:
- Only counts elapsed time during configured business hours
- Pauses timer outside business hours
- Configurable per policy

### Default Settings:
```json
{
  "business_hours_start": "09:00:00",
  "business_hours_end": "17:00:00",
  "business_days": [1, 2, 3, 4, 5],  // Monday-Friday
  "timezone": "UTC"
}
```

### Example:
```
Ticket created: Friday 4:00 PM
Business hours end: 5:00 PM
Business hours resume: Monday 9:00 AM

Elapsed time counted: 1 hour (Friday 4-5 PM only)
Weekend and nights: Not counted
```

---

## 📈 Dashboard Metrics

### Real-Time Dashboard (http://localhost:8080/sla)

The SLA Management dashboard shows live metrics updated every 5 minutes:

| Metric | Description | Source |
|--------|-------------|--------|
| **Total Policies** | Number of active SLA policies | `sla_policies` table |
| **Recent Breaches** | Breaches in last 7 days | `sla_breaches` table |
| **Approaching Breach** | Tickets at risk (>80% time) | Real-time calculation |
| **Last Updated** | Timestamp of last data refresh | Current server time |

### Dashboard Views:

1. **Dashboard Tab**
   - Key metrics summary
   - Policy compliance overview
   - Breach trends

2. **Policies Tab**
   - List of all SLA policies
   - Edit/delete policy actions
   - Create new policies

3. **Breaches Tab**
   - Recent breach history
   - Breach analysis
   - Ticket details

---

## 🔔 Notification System

### Automatic Notifications

When a breach is detected, the system automatically:

1. **Identifies recipient**:
   - Primary: Ticket's assigned agent
   - Secondary: Escalation assignee (if enabled)

2. **Sends notification**:
   - Email notification
   - In-app notification
   - Slack/Teams integration (if configured)

3. **Notification content**:
   - Ticket ID and title
   - Breach type (First Response / Resolution)
   - Time exceeded
   - Policy name
   - Action required

### Example Notification:

```
🚨 SLA Breach Alert

Ticket: DEMO-005 - Database backup failure
Priority: Critical
Breach Type: First Response Time
Policy: Critical Priority SLA
Time Limit: 15 minutes
Elapsed: 20 minutes
Status: BREACHED

Action Required: Please respond to this ticket immediately.
```

---

## 🔧 Technical Implementation

### Service Architecture

```
┌─────────────────────────────────────────────────┐
│            SLA Service (Port 3016)              │
├─────────────────────────────────────────────────┤
│                                                 │
│  Cron Jobs (node-cron):                        │
│  ├─ checkSLABreaches() - Every 5 minutes       │
│  └─ generateDailySLAReport() - Daily 6 AM      │
│                                                 │
│  Database Tables:                               │
│  ├─ sla_policies      (Policy definitions)     │
│  ├─ sla_breaches      (Breach records)         │
│  └─ tickets           (Ticket data)            │
│                                                 │
│  External Services:                             │
│  └─ notification-service (Port 3009)           │
│                                                 │
└─────────────────────────────────────────────────┘
```

### Cron Schedule Configuration

```javascript
// File: backend-ex/microservices/sla-service/server.cjs

// Schedule background jobs
cron.schedule('*/5 * * * *', checkSLABreaches);        // Every 5 minutes
cron.schedule('0 6 * * *', generateDailySLAReport);    // Daily at 6 AM

console.log('📅 SLA background jobs scheduled');
console.log('   - Breach check: Every 5 minutes');
console.log('   - Daily report: 6:00 AM');

// Run initial check after startup
setTimeout(checkSLABreaches, 10000);
```

### Database Schema

#### sla_policies table
```sql
CREATE TABLE sla_policies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  name VARCHAR(255) NOT NULL,
  description TEXT,
  priority VARCHAR(50) NOT NULL,
  category VARCHAR(100),
  first_response_time INTEGER NOT NULL,
  response_time INTEGER NOT NULL,
  resolution_time INTEGER NOT NULL,
  business_hours_only BOOLEAN DEFAULT false,
  business_hours_start TIME,
  business_hours_end TIME,
  business_days INTEGER[],
  timezone VARCHAR(50) DEFAULT 'UTC',
  escalation_enabled BOOLEAN DEFAULT false,
  escalation_time INTEGER,
  escalation_assignee_id UUID,
  is_active BOOLEAN DEFAULT true,
  created_by UUID,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
```

---

## 🎯 Best Practices

### 1. Policy Configuration

✅ **DO:**
- Set realistic time limits based on your team's capacity
- Use business hours for non-critical tickets
- Enable escalation for critical priorities
- Regularly review compliance reports

❌ **DON'T:**
- Set impossibly short time limits (causes alert fatigue)
- Disable breach checking (defeats purpose)
- Ignore breach notifications
- Have overlapping policies for same priority

### 2. Monitoring

✅ **Monitor:**
- Daily compliance reports at 6 AM
- SLA dashboard metrics
- Breach trends over time
- Team response patterns

✅ **Review:**
- Weekly SLA compliance percentages
- Policy effectiveness
- Team capacity vs. SLA targets
- Escalation patterns

### 3. Optimization

🎯 **Improve SLA Compliance:**
- Analyze breach patterns
- Adjust time limits if consistently missed
- Ensure proper agent assignment
- Use automation for routine responses
- Implement knowledge base for faster resolutions

---

## 🔍 Troubleshooting

### Issue: No breaches detected but tickets overdue

**Cause**: SLA service may not be running  
**Solution**: 
```bash
cd backend-ex
pm2 list | grep sla-service
pm2 restart sla-service
```

### Issue: Notifications not sent

**Cause**: Notification service connection issue  
**Solution**:
```bash
pm2 restart notification-service
# Check logs
pm2 logs sla-service
```

### Issue: Wrong breach calculations

**Cause**: Business hours misconfiguration  
**Solution**: Check policy `business_hours_only`, `business_days`, `timezone`

---

## 📚 Related Documentation

- [Main README](../../README.md)
- [Architecture Guide](../ARCHITECTURE.md)
- [Notification System](./NOTIFICATION_SYSTEM_GUIDE.md)

---

## ✅ Summary

**Key Takeaways:**

1. ✅ SLA monitoring is **fully automated** - no manual intervention needed
2. ✅ Breach checks run **every 5 minutes** automatically
3. ✅ Daily reports generated at **6:00 AM** every day
4. ✅ Notifications sent **automatically** on breach detection
5. ✅ Dashboard updates in **real-time** with latest metrics
6. ✅ Business hours support for **flexible time tracking**
7. ✅ Escalation policies for **automated routing**

**You don't need to:**
- ❌ Set up cron jobs manually
- ❌ Write scripts to check breaches
- ❌ Manually send notifications
- ❌ Calculate compliance reports
- ❌ Monitor breach status constantly

**The system handles everything automatically!** 🎉
