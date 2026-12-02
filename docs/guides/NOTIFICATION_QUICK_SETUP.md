# FlowTicket Notification System - Quick Setup Guide

## 🚀 Quick Start (5 minutes)

### 1. Prerequisites Check
```bash
# Verify required services
docker ps | grep postgres  # PostgreSQL should be running
docker ps | grep redis     # Redis should be running
pm2 list                   # All microservices should be online
```

### 2. Database Setup
```bash
# Create notification preferences table
docker exec -it flowticket-postgres psql -U flowticket -d flowticket -c "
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
        \"ticket_assigned\": {\"email\": true, \"sms\": false, \"in_app\": true},
        \"ticket_updated\": {\"email\": true, \"sms\": false, \"in_app\": true},
        \"ticket_closed\": {\"email\": false, \"sms\": false, \"in_app\": true},
        \"comment_added\": {\"email\": true, \"sms\": false, \"in_app\": true},
        \"priority_changed\": {\"email\": true, \"sms\": true, \"in_app\": true},
        \"due_date_reminder\": {\"email\": true, \"sms\": true, \"in_app\": true},
        \"escalation\": {\"email\": true, \"sms\": true, \"in_app\": true}
    }'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now(),
    UNIQUE(user_id, tenant_id)
);"
```

### 3. Verify Services
```bash
# Test notification service
curl -X GET "http://localhost:3009/health"

# Test API Gateway routing
curl -X GET "http://localhost:3080/api/user/notifications/preferences" \
  -H "Authorization: Bearer mock-token"
```

### 4. Start Frontend
```bash
cd /path/to/flow-ticket-verse
npm run dev
```

### 5. Access Features
- **User Settings**: http://localhost:8081/settings/notifications
- **Admin Dashboard**: http://localhost:8081/admin/notifications
- **Sidebar Navigation**: Configuration → Notifications

## 🎯 Testing Checklist

- [ ] Notification service health check passes
- [ ] API Gateway routes notification requests
- [ ] Database tables exist
- [ ] Frontend loads without CORS errors
- [ ] User can access notification preferences
- [ ] Admin can access notification dashboard
- [ ] Sidebar navigation shows notification links

## 🔧 Common Issues & Fixes

### CORS Errors
```bash
# Restart API Gateway if CORS issues persist
pm2 restart api-gateway
```

### Database Connection
```bash
# Check if tables exist
docker exec -it flowticket-postgres psql -U flowticket -d flowticket -c "\dt" | grep notification
```

### Service Not Running
```bash
# Restart notification service
pm2 restart notification-service

# Check logs
pm2 logs notification-service --lines 10
```

## 📁 Key Files Modified

- `backend-ex/microservices/notification-service/server.js` - Main service
- `backend-ex/api-gateway-direct.js` - API Gateway routing
- `src/services/notificationService.ts` - Frontend API client
- `src/components/notifications/` - React components
- `src/components/layout/EnterpriseSidebar.tsx` - Navigation

## 🏆 Success Indicators

✅ All PM2 services online
✅ No CORS errors in browser console
✅ API endpoints return data
✅ Frontend components load properly
✅ Navigation menu shows notification options

---

*Setup time: ~5 minutes*
*For detailed documentation: See NOTIFICATION_SYSTEM_GUIDE.md*
