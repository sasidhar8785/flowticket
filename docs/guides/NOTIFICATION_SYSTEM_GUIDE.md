# FlowTicket Enterprise Notification System

## Overview

The FlowTicket Enterprise Notification System provides a comprehensive, role-based notification platform that enables organizations to manage communications across multiple channels including email, SMS, in-app notifications, and webhooks.

## Table of Contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Setup & Installation](#setup--installation)
4. [User Guide](#user-guide)
5. [Admin Guide](#admin-guide)
6. [API Reference](#api-reference)
7. [Configuration](#configuration)
8. [Troubleshooting](#troubleshooting)

## Features

### Core Capabilities
- **Multi-Channel Delivery**: Email, SMS, In-App, Webhook notifications
- **Role-Based Access**: Different interfaces for users vs administrators
- **Real-Time Notifications**: WebSocket-powered live updates
- **Notification Preferences**: User-controlled channel and type settings
- **Quiet Hours**: Time-based notification filtering
- **Analytics & Monitoring**: Enterprise dashboard with metrics
- **Template Management**: Customizable notification templates
- **Rule Engine**: Automated notification triggers
- **Multi-Tenant Support**: Tenant-isolated notifications

### Channel Support
- **Email**: SMTP, SendGrid, AWS SES integration
- **SMS**: Programmable SMS via API providers
- **In-App**: Real-time browser notifications
- **Webhook**: HTTP callbacks for external integrations

## Architecture

### Microservices Design
```
Frontend (React) → API Gateway (Port 3080) → Notification Service (Port 3009)
                                           ↓
                  PostgreSQL Database ← → Redis Cache ← → WebSocket Server
```

### Key Components
- **Notification Service**: Core microservice handling all notification logic
- **API Gateway**: Centralized routing with CORS and rate limiting
- **Database Layer**: PostgreSQL with notification queues and preferences
- **Cache Layer**: Redis for performance and real-time features
- **WebSocket Server**: Live notification delivery

## Setup & Installation

### Prerequisites
- Node.js 18+
- PostgreSQL 15+
- Redis 6+
- Docker (optional)

### Database Setup

1. **Create Required Tables**:
```sql
-- Notification preferences table
CREATE TABLE IF NOT EXISTS notification_preferences (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    email_enabled BOOLEAN DEFAULT true,
    sms_enabled BOOLEAN DEFAULT false,
    in_app_enabled BOOLEAN DEFAULT true,
    webhook_enabled BOOLEAN DEFAULT false,
    quiet_hours_start TIME,
    quiet_hours_end TIME,
    timezone VARCHAR(50) DEFAULT 'UTC',
    notification_types JSONB DEFAULT '{
        "ticket_assigned": {"email": true, "sms": false, "in_app": true},
        "ticket_updated": {"email": true, "sms": false, "in_app": true},
        "ticket_closed": {"email": false, "sms": false, "in_app": true},
        "comment_added": {"email": true, "sms": false, "in_app": true},
        "priority_changed": {"email": true, "sms": true, "in_app": true},
        "due_date_reminder": {"email": true, "sms": true, "in_app": true},
        "escalation": {"email": true, "sms": true, "in_app": true}
    }'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
    UNIQUE(user_id, tenant_id)
);

-- Additional tables: notification_queue, notification_templates, etc.
-- (See migration files for complete schema)
```

### Environment Configuration

2. **Update .env file**:
```bash
# Notification Service Configuration
NOTIFICATION_SERVICE_PORT=3009
ALLOWED_ORIGINS=http://localhost:8080,http://localhost:8081,http://localhost:3000

# Email Configuration
EMAIL_PROVIDER=smtp
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@domain.com
SMTP_PASS=your-app-password

# Redis Configuration
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=your-redis-password
```

### Service Startup

3. **Start Services**:
```bash
# Start all microservices
cd backend-ex
pm2 start ecosystem.config.js

# Verify services are running
pm2 list

# Check notification service specifically
pm2 logs notification-service
```

4. **Start Frontend**:
```bash
# Start React development server
npm run dev
```

## User Guide

### Accessing Notification Settings

1. **Navigate to Settings**:
   - Log into FlowTicket
   - Go to **Configuration** → **Notifications** in the sidebar
   - Or visit: `http://localhost:8081/settings/notifications`

### Managing Personal Preferences

#### Channel Settings
- **Email Notifications**: Toggle email delivery on/off
- **SMS Notifications**: Enable/disable SMS alerts
- **In-App Notifications**: Control browser notifications
- **Webhook Notifications**: For external integrations

#### Notification Types
Configure which events trigger notifications:
- **Ticket Assigned**: When a ticket is assigned to you
- **Ticket Updated**: When ticket status/details change
- **Comment Added**: New comments on your tickets
- **Priority Changed**: Ticket priority modifications
- **Due Date Reminders**: Upcoming deadline alerts
- **Escalations**: Critical ticket escalations

#### Quiet Hours
- Set start and end times to pause notifications
- Configure timezone for accurate scheduling
- Useful for work-life balance

### Notification Bell

1. **Header Notification Icon**:
   - Click the bell icon in the top-right header
   - View recent notifications
   - Mark notifications as read
   - Quick access to notification settings

2. **Real-Time Updates**:
   - Notifications appear instantly via WebSocket
   - Badge shows unread count
   - Sound alerts for critical notifications

## Admin Guide

### Admin Dashboard Access

1. **Navigate to Admin Interface**:
   - Go to **Administration** → **Notification Center** in sidebar
   - Or visit: `http://localhost:8081/admin/notifications`
   - Requires admin or tenant_admin role

### Dashboard Features

#### Overview Metrics
- **Total Notifications**: All notifications in system
- **Success Rate**: Delivery success percentage
- **Recent Activity**: 24-hour notification volume
- **Channel Performance**: Delivery rates by channel

#### Notification Management
- **Queue Monitoring**: View pending notifications
- **Failed Delivery Tracking**: Retry failed notifications
- **Template Management**: Create/edit notification templates
- **Rule Configuration**: Set up automated triggers

#### Analytics
- **Delivery Statistics**: Success/failure rates
- **Channel Analysis**: Performance by email/SMS/in-app
- **User Engagement**: Read rates and interaction metrics
- **Trend Analysis**: Volume trends over time

### Creating Notifications

1. **Quick Actions Method**:
   - Click **Create** → **New Notification** in sidebar
   - Fill out notification details
   - Select recipients and channels
   - Send immediately or schedule

2. **Template-Based Creation**:
   - Use pre-defined templates
   - Customize variables and content
   - Bulk send to user groups

### System Configuration

#### Email Setup
```javascript
// Email provider configuration
const emailConfig = {
  provider: 'smtp', // or 'sendgrid', 'ses'
  smtp: {
    host: 'smtp.gmail.com',
    port: 587,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  }
};
```

#### SMS Integration
```javascript
// SMS provider setup (example with Twilio)
const smsConfig = {
  provider: 'twilio',
  accountSid: process.env.TWILIO_SID,
  authToken: process.env.TWILIO_TOKEN,
  fromNumber: process.env.TWILIO_FROM
};
```

## API Reference

### User Endpoints

#### Get User Preferences
```http
GET /api/user/notifications/preferences
Authorization: Bearer <token>
```

Response:
```json
{
  "success": true,
  "data": {
    "preferences": {
      "email_enabled": true,
      "sms_enabled": false,
      "in_app_enabled": true,
      "quiet_hours_start": "22:00",
      "quiet_hours_end": "08:00",
      "timezone": "America/New_York",
      "notification_types": {
        "ticket_assigned": {
          "email": true,
          "sms": false,
          "in_app": true
        }
      }
    }
  }
}
```

#### Update User Preferences
```http
PUT /api/user/notifications/preferences
Authorization: Bearer <token>
Content-Type: application/json

{
  "email_enabled": true,
  "sms_enabled": false,
  "quiet_hours_start": "22:00",
  "quiet_hours_end": "08:00",
  "timezone": "America/New_York"
}
```

### Admin Endpoints

#### Get Dashboard Data
```http
GET /api/admin/notifications/dashboard
Authorization: Bearer <admin-token>
```

#### Create Notification
```http
POST /api/admin/notifications
Authorization: Bearer <admin-token>
Content-Type: application/json

{
  "title": "System Maintenance",
  "message": "Scheduled maintenance tonight",
  "recipients": ["user1", "user2"],
  "channels": ["email", "in_app"],
  "priority": "high"
}
```

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `NOTIFICATION_SERVICE_PORT` | Service port | `3009` |
| `ALLOWED_ORIGINS` | CORS origins | `localhost:8080,8081` |
| `EMAIL_PROVIDER` | Email service | `smtp` |
| `SMTP_HOST` | SMTP server | `localhost` |
| `REDIS_HOST` | Redis server | `localhost` |
| `WEBHOOK_TIMEOUT` | Webhook timeout | `5000ms` |

### Feature Flags

```javascript
// Feature toggles
const features = {
  email_notifications: true,
  sms_notifications: true,
  webhook_notifications: true,
  real_time_notifications: true,
  notification_analytics: true
};
```

## Troubleshooting

### Common Issues

#### CORS Errors
**Problem**: Browser blocks API requests
**Solution**: Verify CORS origins in API Gateway:
```javascript
// backend-ex/api-gateway-direct.js
app.use(cors({
  origin: ['http://localhost:8080', 'http://localhost:8081'],
  credentials: true
}));
```

#### Database Connection
**Problem**: Database connection failures
**Solution**: 
1. Verify PostgreSQL is running
2. Check connection string in `.env`
3. Ensure notification tables exist

#### Email Delivery Issues
**Problem**: Emails not sending
**Solution**:
1. Verify SMTP credentials
2. Check spam/junk folders
3. Review email service logs

#### WebSocket Connection
**Problem**: Real-time notifications not working
**Solution**:
1. Check WebSocket port (3009)
2. Verify browser WebSocket support
3. Check firewall settings

### Debug Commands

```bash
# Check service status
pm2 list

# View service logs
pm2 logs notification-service

# Test API endpoints
curl -X GET "http://localhost:3080/api/user/notifications/preferences" \
  -H "Authorization: Bearer token"

# Database connection test
docker exec -it flowticket-postgres psql -U flowticket -d flowticket -c "SELECT COUNT(*) FROM notification_preferences;"
```

### Performance Optimization

1. **Redis Caching**: Enable Redis for better performance
2. **Database Indexing**: Add indexes on frequently queried columns
3. **Connection Pooling**: Configure database connection pools
4. **Rate Limiting**: Implement rate limiting for API endpoints

## Support

For additional support:
- Check system logs: `pm2 logs notification-service`
- Review API documentation: `/api/docs`
- Contact system administrator
- Report issues to development team

---

*Last updated: August 20, 2025*
*Version: 1.0.0*
