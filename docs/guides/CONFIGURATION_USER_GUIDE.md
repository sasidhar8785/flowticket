# 🎯 Enterprise Configuration System - User Guide

## How to Configure & Use the Multi-Tenant Configuration System

### 📋 **Quick Start Guide**

#### 1. **Access the Configuration System**
```typescript
// In your React app, import and use:
import { ConfigurationSystemDemo } from '@/components/ConfigurationSystemDemo';
import { ConfigurationAdminPanel } from '@/components/configuration/ConfigurationAdminPanel';

// For admin users:
<ConfigurationSystemDemo userRole="admin" />

// For direct admin configuration:
<ConfigurationAdminPanel userRole="admin" tenantId="your-tenant-uuid" />
```

#### 2. **Navigation Integration**
Add a menu item to your navigation that routes to the configuration system:
```typescript
// In your main navigation
{
  path: '/admin/configuration',
  component: ConfigurationSystemDemo,
  role: 'admin'
}
```

---

## 🔧 **Admin Configuration Guide**

### **Step 1: Access Admin Configuration Panel**
1. **Login as Admin**: Ensure you have admin role permissions
2. **Navigate to**: `/admin/configuration` or use the ConfigurationSystemDemo component
3. **Select Tab**: "🔧 Admin Configuration"

### **Step 2: Configure Status Workflows**

#### **What You Can Configure:**
- **Status States**: Define ticket statuses (open, in_progress, resolved, closed)
- **Transitions**: Control which statuses can change to which
- **Role Permissions**: Specify which user roles can make transitions
- **Colors & Display**: Customize appearance

#### **How to Configure:**
1. **Select "Status Workflow" tab** in the admin panel
2. **Edit the JSON configuration** in the left panel:
```json
{
  "name": "Custom Workflow",
  "states": [
    {
      "id": "open",
      "name": "Open",
      "type": "open",
      "color": "#3b82f6"
    },
    {
      "id": "in_progress", 
      "name": "In Progress",
      "type": "in_progress",
      "color": "#8b5cf6"
    }
  ],
  "transitions": [
    {
      "id": "open_to_progress",
      "from": "open",
      "to": "in_progress", 
      "name": "Start Work",
      "allowedRoles": ["*"]
    }
  ],
  "defaultState": "open"
}
```
3. **Preview changes** in the right panel
4. **Click "Save Workflow"** to apply changes

### **Step 3: Configure Priority Levels**

#### **What You Can Configure:**
- **Priority Levels**: low, medium, high, critical
- **SLA Hours**: Response time requirements
- **Colors**: Visual priority indicators
- **Escalation Rules**: Automatic priority escalation

#### **How to Configure:**
1. **Select "Priority Levels" tab**
2. **Edit the JSON configuration**:
```json
[
  {
    "id": "low",
    "name": "Low",
    "color": "#10b981",
    "level": 1,
    "slaHours": 72
  },
  {
    "id": "critical",
    "name": "Critical", 
    "color": "#ef4444",
    "level": 4,
    "slaHours": 4
  }
]
```
3. **Save Priority Configuration**

### **Step 4: Configure Custom Field Sections**

#### **What You Can Configure:**
- **Form Sections**: Organize ticket fields into logical groups
- **Section Order**: Control display sequence
- **Icons**: Visual section indicators
- **Category-specific fields**: Different fields per ticket category

#### **How to Configure:**
1. **Select "Custom Fields" tab**
2. **Edit the JSON configuration**:
```json
[
  {
    "id": "general",
    "icon": "info",
    "name": "General Information", 
    "order": 1
  },
  {
    "id": "technical",
    "icon": "settings",
    "name": "Technical Details",
    "order": 2  
  }
]
```
3. **Save Field Sections**

---

## 🏗️ **Hierarchical Configuration Levels**

### **Understanding the Inheritance:**
```
Category Level (Highest Priority)
    ↓ inherits from
Tenant Level (Medium Priority)  
    ↓ inherits from
Global Level (Default/Fallback)
```

### **Configuration Scope Selector:**
In the admin panel, use the dropdown to select:
- **"All Categories"**: Configure at tenant level (applies to all categories)
- **"Technical"**: Configure for technical support tickets only
- **"Billing"**: Configure for billing-related tickets only
- **"General"**: Configure for general inquiry tickets

### **How Inheritance Works:**
1. **System checks Category level first** - if configuration exists, use it
2. **Falls back to Tenant level** - if no category config, use tenant config  
3. **Falls back to Global level** - if no tenant config, use global defaults

---

## 🎮 **Live Demo & Testing**

### **Test Different Configurations:**
1. **Go to "🎮 Live Demo" tab**
2. **Select different categories** using the category buttons
3. **Watch configurations change** based on inheritance
4. **Test status transitions** with different user roles
5. **Observe SLA timers** on priority levels

### **Integration in Ticket Forms:**
```typescript
// In your ticket creation/edit forms:
import { StatusWorkflowSelector, PriorityLevelSelector } from '@/components/configuration';

<StatusWorkflowSelector 
  currentStatus={ticket.status}
  ticketCategory={ticket.category}
  userRole={currentUser.role}
  onStatusChange={handleStatusChange}
/>

<PriorityLevelSelector
  currentPriority={ticket.priority}
  ticketCategory={ticket.category} 
  onPriorityChange={handlePriorityChange}
  showSLA={true}
/>
```

---

## 🔌 **API Usage for Developers**

### **Authentication Required:**
All API calls need JWT token with tenant information:
```javascript
const token = "your-jwt-token";
const headers = {
  'Authorization': `Bearer ${token}`,
  'Content-Type': 'application/json'
};
```

### **Get Configurations:**
```javascript
// Get status workflow for current tenant
const workflow = await fetch('/api/configurations/status-workflow', { headers });

// Get workflow for specific category  
const techWorkflow = await fetch('/api/configurations/status-workflow?category=technical', { headers });

// Get priority levels
const priorities = await fetch('/api/configurations/priority-levels', { headers });

// Get custom field sections
const sections = await fetch('/api/configurations/custom-field-sections', { headers });
```

### **Update Configurations (Admin Only):**
```javascript
// Update tenant-level workflow
await fetch('/api/configurations/tenant/status_workflow/default', {
  method: 'PUT',
  headers,
  body: JSON.stringify({
    configValue: { /* your workflow config */ },
    inheritsFromGlobal: false
  })
});
```

### **Validate Status Transitions:**
```javascript
// Check if status transition is allowed
const validation = await fetch('/api/configurations/validate-transition', {
  method: 'POST', 
  headers,
  body: JSON.stringify({
    from: 'open',
    to: 'resolved',
    userRole: 'user',
    category: 'technical'
  })
});
```

---

## 🚀 **Production Deployment**

### **Environment Setup:**
Ensure these environment variables are set:
```bash
DATABASE_URL=postgresql://flowticket:<db-password>@localhost:5432/flowticket
JWT_SECRET=your-secret-key-here-make-it-complex
PORT=3011
```

### **Service Status:**
Check that the configuration service is running:
```bash
# Check PM2 status
pm2 status

# Should see configuration-service running on port 3011
# API Gateway should route /api/configurations/* to port 3011
```

### **Testing the Setup:**
```bash
# Test health endpoint
curl http://localhost:3011/health

# Test through API gateway  
curl http://localhost:3080/api/configurations/status-workflow \
  -H "Authorization: Bearer YOUR-JWT-TOKEN"
```

---

## 📝 **Best Practices**

### **Configuration Management:**
1. **Start with Global defaults** - Set up system-wide configurations first
2. **Customize per Tenant** - Override global settings for specific tenants
3. **Fine-tune per Category** - Create category-specific workflows when needed
4. **Test before Production** - Use the demo tab to verify configurations
5. **Backup configurations** - Export JSON before making major changes

### **Security:**
- **Admin-only access** - Only admin users can modify configurations
- **JWT Authentication** - All API calls require valid tenant tokens
- **Tenant isolation** - Each tenant's configurations are separate
- **Role-based transitions** - Status changes respect user permissions

### **Performance:**
- **Hierarchical caching** - Configurations are cached for fast access
- **Optimized queries** - Database queries use proper indexing
- **Real-time updates** - Changes apply immediately without restart

---

## 🆘 **Troubleshooting**

### **Configuration Not Loading:**
1. Check JWT token is valid and contains tenant information
2. Verify configuration service is running on port 3011
3. Check API gateway routing to /api/configurations/*

### **Status Transitions Not Working:**
1. Verify user role has permission for the transition
2. Check workflow configuration has the transition defined
3. Ensure 'allowedRoles' includes current user role or '*'

### **Category Inheritance Issues:**
1. Check category name matches exactly (case-sensitive)
2. Verify category configuration exists in database
3. Test fallback to tenant level if category config missing

---

## 🎯 **Ready to Use!**

The enterprise configuration system is now fully functional and ready for production use. Start by accessing the admin panel and customizing your workflows, priorities, and field sections according to your business needs!
