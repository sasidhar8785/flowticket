# FlowTicket Notification API Reference

## Base URL
```
http://localhost:3080/api
```

## Authentication
All endpoints require Bearer token authentication:
```
Authorization: Bearer <token>
```

## User Notification Endpoints

### Get User Preferences
Retrieve current user's notification preferences.

```http
GET /user/notifications/preferences
```

**Response:**
```json
{
  "success": true,
  "data": {
    "preferences": {
      "email_enabled": true,
      "sms_enabled": false,
      "in_app_enabled": true,
      "webhook_enabled": false,
      "quiet_hours_start": "22:00",
      "quiet_hours_end": "08:00",
      "timezone": "UTC",
      "notification_types": {
        "ticket_assigned": {"email": true, "sms": false, "in_app": true},
        "ticket_updated": {"email": true, "sms": false, "in_app": true},
        "ticket_closed": {"email": false, "sms": false, "in_app": true},
        "comment_added": {"email": true, "sms": false, "in_app": true},
        "priority_changed": {"email": true, "sms": true, "in_app": true},
        "due_date_reminder": {"email": true, "sms": true, "in_app": true},
        "escalation": {"email": true, "sms": true, "in_app": true}
      }
    },
    "recent_notifications": [],
    "user_id": "11111111-0000-0000-0000-000000000001",
    "tenant_id": "10000000-0000-0000-0000-000000000001"
  }
}
```

### Update User Preferences
Update current user's notification preferences.

```http
PUT /user/notifications/preferences
```

**Request Body:**
```json
{
  "email_enabled": true,
  "sms_enabled": false,
  "in_app_enabled": true,
  "webhook_enabled": false,
  "quiet_hours_start": "22:00",
  "quiet_hours_end": "08:00",
  "timezone": "America/New_York",
  "notification_types": {
    "ticket_assigned": {"email": true, "sms": false, "in_app": true},
    "ticket_updated": {"email": true, "sms": false, "in_app": true}
  }
}
```

**Response:**
```json
{
  "success": true,
  "message": "Preferences updated successfully"
}
```

### Get User Notifications
Retrieve user's notifications with pagination.

```http
GET /user/notifications?limit=10&offset=0&status=unread
```

**Query Parameters:**
- `limit` (optional): Number of notifications to return (default: 10)
- `offset` (optional): Number of notifications to skip (default: 0)
- `status` (optional): Filter by status (read, unread, all)
- `type` (optional): Filter by notification type

**Response:**
```json
{
  "success": true,
  "data": {
    "notifications": [
      {
        "id": "notification-id",
        "title": "Ticket Assigned",
        "message": "You have been assigned ticket #123",
        "type": "ticket_assigned",
        "channel": "in_app",
        "status": "unread",
        "created_at": "2025-08-20T07:00:00Z",
        "action_url": "/tickets/123"
      }
    ],
    "total": 25,
    "unread_count": 5
  }
}
```

### Mark Notification as Read
Mark a specific notification as read.

```http
POST /user/notifications/{id}/read
```

**Response:**
```json
{
  "success": true,
  "message": "Notification marked as read"
}
```

## Admin Notification Endpoints

### Get Dashboard Data
Retrieve comprehensive notification system analytics (Admin only).

```http
GET /admin/notifications/dashboard
```

**Response:**
```json
{
  "success": true,
  "data": {
    "overview": {
      "total_notifications": 1250,
      "sent_count": 1180,
      "pending_count": 25,
      "failed_count": 45,
      "read_count": 850,
      "last_24h_count": 156,
      "last_7d_count": 892,
      "success_rate": "94.40",
      "read_rate": "72.03"
    },
    "notification_types": [
      {
        "notification_type": "ticket_assigned",
        "count": "485",
        "sent_count": "465"
      },
      {
        "notification_type": "ticket_updated", 
        "count": "320",
        "sent_count": "310"
      }
    ],
    "channels": [
      {
        "channel": "email",
        "count": "680",
        "sent_count": "645",
        "failed_count": "35"
      },
      {
        "channel": "in_app",
        "count": "570",
        "sent_count": "535",
        "failed_count": "10"
      }
    ],
    "recent_activity": [
      {
        "hour": "2025-08-20T07:00:00.000Z",
        "count": "23"
      }
    ],
    "active_rules": 12
  }
}
```

### Create Notification
Send a new notification to specified users (Admin only).

```http
POST /admin/notifications
```

**Request Body:**
```json
{
  "title": "System Maintenance Alert",
  "message": "Scheduled maintenance will occur tonight from 10 PM to 2 AM EST",
  "notification_type": "system_maintenance",
  "priority": "high",
  "channels": ["email", "in_app"],
  "recipients": {
    "user_ids": ["user1", "user2"],
    "roles": ["admin"],
    "all_users": false
  },
  "schedule_at": "2025-08-20T22:00:00Z",
  "action_url": "/maintenance",
  "action_text": "View Details"
}
```

**Response:**
```json
{
  "success": true,
  "notification_id": "notif-12345",
  "message": "Notification created successfully",
  "scheduled_for": "2025-08-20T22:00:00Z",
  "recipient_count": 25
}
```

### Get Notification Queue
View pending notifications in the queue (Admin only).

```http
GET /admin/notifications/queue?status=pending&limit=20
```

**Query Parameters:**
- `status` (optional): Filter by status (pending, processing, failed)
- `limit` (optional): Number of items to return
- `priority` (optional): Filter by priority level

**Response:**
```json
{
  "success": true,
  "data": {
    "queue_items": [
      {
        "id": "queue-item-123",
        "template_id": "template-456",
        "recipient": "user@example.com",
        "status": "pending",
        "attempts": 0,
        "max_attempts": 3,
        "scheduled_at": "2025-08-20T08:00:00Z",
        "created_at": "2025-08-20T07:45:00Z"
      }
    ],
    "total": 45,
    "stats": {
      "pending": 25,
      "processing": 5,
      "failed": 15
    }
  }
}
```

### Retry Failed Notifications
Retry failed notification deliveries (Admin only).

```http
POST /admin/notifications/retry
```

**Request Body:**
```json
{
  "notification_ids": ["notif-1", "notif-2"],
  "retry_all_failed": false
}
```

**Response:**
```json
{
  "success": true,
  "message": "Retry initiated for 2 notifications",
  "retry_count": 2
}
```

## Template Management Endpoints

### Get Templates
Retrieve notification templates (Admin only).

```http
GET /admin/notifications/templates
```

**Response:**
```json
{
  "success": true,
  "data": {
    "templates": [
      {
        "id": "template-1",
        "name": "Ticket Assigned",
        "subject": "New Ticket Assigned: {{ticket_title}}",
        "body": "You have been assigned ticket #{{ticket_id}}",
        "channel": "email",
        "variables": ["ticket_id", "ticket_title", "assignee_name"],
        "is_active": true
      }
    ]
  }
}
```

### Create Template
Create a new notification template (Admin only).

```http
POST /admin/notifications/templates
```

**Request Body:**
```json
{
  "name": "Custom Alert",
  "subject": "Alert: {{alert_type}}",
  "body": "{{message}}",
  "channel": "email",
  "notification_type": "custom_alert",
  "variables": ["alert_type", "message"],
  "is_active": true
}
```

## Analytics Endpoints

### Get Delivery Statistics
Retrieve detailed delivery analytics (Admin only).

```http
GET /admin/notifications/analytics/delivery?period=7d&channel=email
```

**Query Parameters:**
- `period`: Time period (1d, 7d, 30d, 90d)
- `channel`: Filter by channel (email, sms, in_app, webhook)
- `type`: Filter by notification type

**Response:**
```json
{
  "success": true,
  "data": {
    "period": "7d",
    "total_sent": 1250,
    "successful": 1180,
    "failed": 70,
    "success_rate": 94.4,
    "daily_breakdown": [
      {
        "date": "2025-08-20",
        "sent": 180,
        "successful": 175,
        "failed": 5
      }
    ],
    "failure_reasons": [
      {
        "reason": "invalid_email",
        "count": 35
      },
      {
        "reason": "smtp_timeout",
        "count": 25
      }
    ]
  }
}
```

### Get User Engagement
Retrieve user engagement metrics (Admin only).

```http
GET /admin/notifications/analytics/engagement
```

**Response:**
```json
{
  "success": true,
  "data": {
    "total_users": 150,
    "active_users": 125,
    "avg_read_rate": 72.5,
    "channel_preferences": {
      "email": 89,
      "in_app": 145,
      "sms": 23,
      "webhook": 12
    },
    "top_notification_types": [
      {
        "type": "ticket_assigned",
        "count": 485,
        "read_rate": 85.2
      }
    ]
  }
}
```

## WebSocket Events

### Connection
```javascript
const ws = new WebSocket('ws://localhost:3009');

// Authenticate connection
ws.send(JSON.stringify({
  type: 'authenticate',
  userId: 'user-id',
  tenantId: 'tenant-id',
  token: 'auth-token'
}));
```

### Incoming Events
```javascript
ws.onmessage = (event) => {
  const data = JSON.parse(event.data);
  
  switch(data.type) {
    case 'notification':
      // New notification received
      console.log('New notification:', data.notification);
      break;
      
    case 'notification_read':
      // Notification marked as read
      console.log('Notification read:', data.notification_id);
      break;
      
    case 'preferences_updated':
      // User preferences changed
      console.log('Preferences updated');
      break;
  }
};
```

## Error Responses

### Standard Error Format
```json
{
  "success": false,
  "error": "Error message description",
  "code": "ERROR_CODE",
  "details": {}
}
```

### Common Error Codes
- `UNAUTHORIZED` (401): Invalid or missing authentication
- `FORBIDDEN` (403): Insufficient permissions
- `NOT_FOUND` (404): Resource not found
- `VALIDATION_ERROR` (400): Invalid request data
- `RATE_LIMITED` (429): Too many requests
- `INTERNAL_ERROR` (500): Server error

### Example Error Response
```json
{
  "success": false,
  "error": "Invalid notification type provided",
  "code": "VALIDATION_ERROR",
  "details": {
    "field": "notification_type",
    "allowed_values": ["ticket_assigned", "ticket_updated", "comment_added"]
  }
}
```

## Rate Limiting

- **Rate Limit**: 1000 requests per 15 minutes per IP
- **Headers**: 
  - `RateLimit-Limit`: Maximum requests allowed
  - `RateLimit-Remaining`: Requests remaining in window
  - `RateLimit-Reset`: Time until rate limit resets

## SDKs and Examples

### JavaScript/TypeScript
```typescript
import { NotificationService } from './notificationService';

const notificationService = new NotificationService('http://localhost:3080');

// Get user preferences
const preferences = await notificationService.getUserPreferences();

// Update preferences
await notificationService.updateUserPreferences({
  email_enabled: true,
  quiet_hours_start: '22:00'
});

// Create notification (admin)
await notificationService.createNotification({
  title: 'System Alert',
  message: 'Important system update',
  channels: ['email', 'in_app']
});
```

### cURL Examples
```bash
# Get user preferences
curl -X GET "http://localhost:3080/api/user/notifications/preferences" \
  -H "Authorization: Bearer your-token"

# Create notification
curl -X POST "http://localhost:3080/api/admin/notifications" \
  -H "Authorization: Bearer admin-token" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Test Notification",
    "message": "This is a test",
    "channels": ["in_app"]
  }'
```

---

*API Version: 1.0.0*
*Last Updated: August 20, 2025*
