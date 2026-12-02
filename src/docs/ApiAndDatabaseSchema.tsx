
import React, { useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useAuth } from "@/contexts/AuthContext";

// Role badge for API endpoints
const RoleBadge = ({ role }: { role: string }) => {
  let color = "bg-gray-100 text-gray-800";
  
  if (role === "global_admin") color = "bg-purple-100 text-purple-800";
  else if (role === "tenant_admin") color = "bg-blue-100 text-blue-800";
  else if (role === "editor") color = "bg-green-100 text-green-800";
  else if (role === "viewer") color = "bg-yellow-100 text-yellow-800";
  
  return (
    <span className={`px-2 py-1 rounded-full text-xs font-medium ${color}`}>
      {role.replace('_', ' ')}
    </span>
  );
};

const ApiAndDatabaseSchema = () => {
  // Safely get auth context, handle case where it's not available
  let userRole = null;
  
  try {
    const authContext = useAuth();
    userRole = authContext.user?.role || null;
  } catch (error) {
    console.log('Auth context not available in ApiAndDatabaseSchema, using null values');
  }
  const isGlobalAdmin = userRole === 'global_admin';
  const isTenantAdmin = userRole === 'tenant_admin' || userRole === 'global_admin';
  const [selectedTab, setSelectedTab] = useState("overview");
  
  return (
    <div className="container py-6 space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Complete API Documentation & Database Schema</h1>
        <p className="text-muted-foreground mt-2">
          Comprehensive reference for all screens, API endpoints, and database schemas in the ticket management system.
        </p>
      </div>
      
      <Tabs defaultValue={selectedTab} onValueChange={setSelectedTab}>
        <TabsList className="grid grid-cols-8 w-full max-w-5xl">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="auth">Auth</TabsTrigger>
          <TabsTrigger value="dashboard">Dashboard</TabsTrigger>
          <TabsTrigger value="tickets">Tickets</TabsTrigger>
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="workflows">Workflows</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="schema">Schema</TabsTrigger>
        </TabsList>
        
        {/* Overview */}
        <TabsContent value="overview" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>System Overview</CardTitle>
              <CardDescription>Complete overview of all screens and their functionality</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 border rounded-lg">
                  <h3 className="font-semibold mb-2">Dashboard Screen</h3>
                  <p className="text-sm text-muted-foreground mb-2">Main overview with statistics and charts</p>
                  <div className="text-xs space-y-1">
                    <div>• Total tickets count</div>
                    <div>• Status distribution</div>
                    <div>• Priority breakdown</div>
                    <div>• Recent activity</div>
                  </div>
                </div>
                
                <div className="p-4 border rounded-lg">
                  <h3 className="font-semibold mb-2">Tickets Management</h3>
                  <p className="text-sm text-muted-foreground mb-2">Full CRUD operations for tickets</p>
                  <div className="text-xs space-y-1">
                    <div>• List all tickets</div>
                    <div>• Create new tickets</div>
                    <div>• View ticket details</div>
                    <div>• Update ticket status</div>
                    <div>• Custom fields support</div>
                  </div>
                </div>
                
                <div className="p-4 border rounded-lg">
                  <h3 className="font-semibold mb-2">User Management</h3>
                  <p className="text-sm text-muted-foreground mb-2">Manage users and roles</p>
                  <div className="text-xs space-y-1">
                    <div>• User profiles</div>
                    <div>• Role assignment</div>
                    <div>• Tenant memberships</div>
                    <div>• Avatar management</div>
                  </div>
                </div>
                
                <div className="p-4 border rounded-lg">
                  <h3 className="font-semibold mb-2">Workflows & Automation</h3>
                  <p className="text-sm text-muted-foreground mb-2">Automated ticket processing</p>
                  <div className="text-xs space-y-1">
                    <div>• Workflow creation</div>
                    <div>• Trigger configuration</div>
                    <div>• Action definitions</div>
                    <div>• Workflow monitoring</div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Authentication API */}
        <TabsContent value="auth" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Authentication API</CardTitle>
              <CardDescription>User authentication and profile management</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Sign up</h3>
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /auth/v1/signup
Body: {"{"}
  "email": "user@example.com",
  "password": "password123",
  "data": {"{"}
    "name": "John Doe",
    "role": "customer"
  {"}"}
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Sign in</h3>
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /auth/v1/token?grant_type=password
Body: {"{"}
  "email": "user@example.com",
  "password": "password123"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Get user profile</h3>
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/profiles?select=*&id=eq.{"{user_id}"}</code>
                  </pre>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Dashboard API */}
        <TabsContent value="dashboard" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Dashboard API</CardTitle>
              <CardDescription>Statistics and analytics endpoints</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Dashboard statistics</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <p className="text-sm text-muted-foreground mb-2">Get overview statistics for the dashboard</p>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/rpc/get_dashboard_stats?tenant_id={"{tenant_id}"}

Response: {"{"}
  "totalTickets": 128,
  "openTickets": 42,
  "closedTickets": 86,
  "averageResolutionTime": 6.5
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Tickets by status</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/rpc/get_tickets_by_status?tenant_id={"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Tickets by priority</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/rpc/get_tickets_by_priority?tenant_id={"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Recent tickets</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/rpc/get_recent_tickets?tenant_id={"{tenant_id}"}&limit_count=5</code>
                  </pre>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Tickets API */}
        <TabsContent value="tickets" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Tickets API</CardTitle>
              <CardDescription>Complete ticket management endpoints</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">List tickets</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/tickets?select=*&tenant_id=eq.{"{tenant_id}"}&order=created_at.desc</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Create ticket</h3>
                    <RoleBadge role="editor" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /rest/v1/tickets
Body: {"{"}
  "title": "System crash after update",
  "description": "The system crashes when...",
  "status": "open",
  "priority": "high",
  "category": "technical",
  "tenant_id": "{"{tenant_id}"}",
  "created_by": "{"{user_id}"}"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Get ticket details</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/tickets?select=*,comments(*),custom_field_values(*)&id=eq.{"{ticket_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-amber-50 text-amber-700">PATCH</Badge>
                    <h3 className="font-semibold">Update ticket</h3>
                    <RoleBadge role="editor" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>PATCH /rest/v1/tickets?id=eq.{"{ticket_id}"}
Body: {"{"}
  "status": "in-progress",
  "assigned_to": "{"{user_id}"}"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Add comment</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /rest/v1/comments
Body: {"{"}
  "content": "Working on this issue...",
  "ticket_id": "{"{ticket_id}"}",
  "created_by": "{"{user_id}"}"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Custom fields</h3>
                    <RoleBadge role="viewer" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/custom_fields?select=*&tenant_id=eq.{"{tenant_id}"}</code>
                  </pre>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Users API */}
        <TabsContent value="users" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Users Management API</CardTitle>
              <CardDescription>User and tenant membership management</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">List users</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/profiles?select=*&tenant_id=eq.{"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Create user</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /rest/v1/profiles
Body: {"{"}
  "name": "Jane Doe",
  "email": "jane@example.com",
  "role": "agent",
  "tenant_id": "{"{tenant_id}"}"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-amber-50 text-amber-700">PATCH</Badge>
                    <h3 className="font-semibold">Update user</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>PATCH /rest/v1/profiles?id=eq.{"{user_id}"}
Body: {"{"}
  "role": "admin",
  "name": "Updated Name"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Tenant memberships</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/tenant_memberships?select=*&tenant_id=eq.{"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-red-50 text-red-700">DELETE</Badge>
                    <h3 className="font-semibold">Delete user</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>DELETE /rest/v1/profiles?id=eq.{"{user_id}"}</code>
                  </pre>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Workflows API */}
        <TabsContent value="workflows" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Workflows & Automation API</CardTitle>
              <CardDescription>Workflow management and automation endpoints</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg">
                  <h4 className="font-semibold text-amber-800 mb-2">Note: Workflow Storage</h4>
                  <p className="text-sm text-amber-700">
                    Currently, workflows are stored in local state. For production use, you would need to create a 
                    'workflows' table in the database to persist workflow configurations.
                  </p>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">List workflows (Future)</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <p className="text-sm text-muted-foreground mb-2">Get all workflows for a tenant</p>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/workflows?select=*&tenant_id=eq.{"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Create workflow (Future)</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /rest/v1/workflows
Body: {"{"}
  "name": "Auto-assign High Priority",
  "description": "Automatically assign high priority tickets",
  "trigger_type": "ticket_created",
  "conditions": [{"{"}
    "field": "priority",
    "operator": "equals",
    "value": "high"
  {"}"}],
  "actions": [{"{"}
    "type": "assign_user",
    "user_id": "{"{user_id}"}"
  {"}"}],
  "is_active": true,
  "tenant_id": "{"{tenant_id}"}"
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-amber-50 text-amber-700">PATCH</Badge>
                    <h3 className="font-semibold">Toggle workflow (Future)</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>PATCH /rest/v1/workflows?id=eq.{"{workflow_id}"}
Body: {"{"}
  "is_active": false
{"}"}</code>
                  </pre>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Settings API */}
        <TabsContent value="settings" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Settings & Configuration API</CardTitle>
              <CardDescription>Tenant settings and configuration management</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-4">
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Get tenant settings</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/tenant_settings?select=*&tenant_id=eq.{"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-amber-50 text-amber-700">PATCH</Badge>
                    <h3 className="font-semibold">Update ticket categories</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>PATCH /rest/v1/tenant_settings?tenant_id=eq.{"{tenant_id}"}
Body: {"{"}
  "ticket_categories": ["General", "Technical", "Billing", "Support", "Feature Request"]
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-amber-50 text-amber-700">PATCH</Badge>
                    <h3 className="font-semibold">Update priorities</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>PATCH /rest/v1/tenant_settings?tenant_id=eq.{"{tenant_id}"}
Body: {"{"}
  "priorities": ["Low", "Medium", "High", "Critical", "Urgent"]
{"}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-blue-50 text-blue-700">GET</Badge>
                    <h3 className="font-semibold">Get SLA options</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>GET /rest/v1/sla_options?select=*&tenant_id=eq.{"{tenant_id}"}</code>
                  </pre>
                </div>
                
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <Badge variant="outline" className="bg-green-50 text-green-700">POST</Badge>
                    <h3 className="font-semibold">Create custom field</h3>
                    <RoleBadge role="tenant_admin" />
                  </div>
                  <pre className="p-4 rounded-md bg-slate-950 text-slate-50 text-sm overflow-x-auto">
                    <code>POST /rest/v1/custom_fields
Body: {"{"}
  "name": "Customer Priority",
  "type": "select",
  "description": "Customer tier classification",
  "required": false,
  "options": ["Bronze", "Silver", "Gold", "Platinum"],
  "tenant_id": "{"{tenant_id}"}"
{"}"}</code>
                  </pre>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
        
        {/* Database Schema */}
        <TabsContent value="schema" className="space-y-4 mt-6">
          <Card>
            <CardHeader>
              <CardTitle>Complete Database Schema</CardTitle>
              <CardDescription>All tables, relationships, and constraints</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-8">
                {/* Core Tables */}
                <div>
                  <h3 className="font-semibold text-lg mb-4">Core Tables</h3>
                  
                  {/* Tenants Table */}
                  <div className="mb-6">
                    <h4 className="font-semibold mb-2">tenants</h4>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse border">
                        <thead>
                          <tr className="bg-muted">
                            <th className="p-2 text-left text-sm border">Column</th>
                            <th className="p-2 text-left text-sm border">Type</th>
                            <th className="p-2 text-left text-sm border">Constraints</th>
                            <th className="p-2 text-left text-sm border">Description</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="p-2 text-sm font-medium border">id</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">PRIMARY KEY, DEFAULT gen_random_uuid()</td>
                            <td className="p-2 text-sm border">Unique tenant identifier</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">name</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">Organization name</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">domain</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL, UNIQUE</td>
                            <td className="p-2 text-sm border">Organization domain</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">logo</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NULLABLE</td>
                            <td className="p-2 text-sm border">Logo URL</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">created_at</td>
                            <td className="p-2 text-sm border">timestamptz</td>
                            <td className="p-2 text-sm border">DEFAULT now()</td>
                            <td className="p-2 text-sm border">Creation timestamp</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">updated_at</td>
                            <td className="p-2 text-sm border">timestamptz</td>
                            <td className="p-2 text-sm border">DEFAULT now()</td>
                            <td className="p-2 text-sm border">Last update timestamp</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Profiles Table */}
                  <div className="mb-6">
                    <h4 className="font-semibold mb-2">profiles</h4>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse border">
                        <thead>
                          <tr className="bg-muted">
                            <th className="p-2 text-left text-sm border">Column</th>
                            <th className="p-2 text-left text-sm border">Type</th>
                            <th className="p-2 text-left text-sm border">Constraints</th>
                            <th className="p-2 text-left text-sm border">Description</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="p-2 text-sm font-medium border">id</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">PRIMARY KEY</td>
                            <td className="p-2 text-sm border">User ID (references auth.users)</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">name</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">Full name</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">email</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">Email address</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">role</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">User role (admin, agent, customer)</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">tenant_id</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">NOT NULL, FOREIGN KEY</td>
                            <td className="p-2 text-sm border">References tenants(id)</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">avatar</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NULLABLE</td>
                            <td className="p-2 text-sm border">Avatar image URL</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Tickets Table */}
                  <div className="mb-6">
                    <h4 className="font-semibold mb-2">tickets</h4>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse border">
                        <thead>
                          <tr className="bg-muted">
                            <th className="p-2 text-left text-sm border">Column</th>
                            <th className="p-2 text-left text-sm border">Type</th>
                            <th className="p-2 text-left text-sm border">Constraints</th>
                            <th className="p-2 text-left text-sm border">Description</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td className="p-2 text-sm font-medium border">id</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">PRIMARY KEY, DEFAULT gen_random_uuid()</td>
                            <td className="p-2 text-sm border">Unique ticket identifier</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">title</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">Ticket title/subject</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">description</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">Detailed description</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">status</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">open, in-progress, resolved, closed</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">priority</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">low, medium, high, critical</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">category</td>
                            <td className="p-2 text-sm border">text</td>
                            <td className="p-2 text-sm border">NOT NULL</td>
                            <td className="p-2 text-sm border">Ticket category</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">tenant_id</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">NOT NULL, FOREIGN KEY</td>
                            <td className="p-2 text-sm border">References tenants(id)</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">created_by</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">NOT NULL, FOREIGN KEY</td>
                            <td className="p-2 text-sm border">References profiles(id)</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">assigned_to</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">NULLABLE, FOREIGN KEY</td>
                            <td className="p-2 text-sm border">References profiles(id)</td>
                          </tr>
                          <tr className="bg-muted/50">
                            <td className="p-2 text-sm font-medium border">sla_id</td>
                            <td className="p-2 text-sm border">uuid</td>
                            <td className="p-2 text-sm border">NULLABLE, FOREIGN KEY</td>
                            <td className="p-2 text-sm border">References sla_options(id)</td>
                          </tr>
                          <tr>
                            <td className="p-2 text-sm font-medium border">due_date</td>
                            <td className="p-2 text-sm border">timestamptz</td>
                            <td className="p-2 text-sm border">NULLABLE</td>
                            <td className="p-2 text-sm border">Ticket due date</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                {/* Configuration Tables */}
                <div>
                  <h3 className="font-semibold text-lg mb-4">Configuration Tables</h3>
                  
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="p-4 border rounded-lg">
                      <h4 className="font-semibold mb-2">tenant_settings</h4>
                      <ul className="text-sm space-y-1">
                        <li>• id (uuid, PK)</li>
                        <li>• tenant_id (uuid, FK → tenants)</li>
                        <li>• support_email (text)</li>
                        <li>• primary_color (text, nullable)</li>
                        <li>• priorities (text[])</li>
                        <li>• ticket_categories (text[])</li>
                        <li>• created_at, updated_at</li>
                      </ul>
                    </div>
                    
                    <div className="p-4 border rounded-lg">
                      <h4 className="font-semibold mb-2">sla_options</h4>
                      <ul className="text-sm space-y-1">
                        <li>• id (uuid, PK)</li>
                        <li>• tenant_id (uuid, FK → tenants)</li>
                        <li>• name (text)</li>
                        <li>• response_time (integer, hours)</li>
                        <li>• resolution_time (integer, hours)</li>
                        <li>• created_at, updated_at</li>
                      </ul>
                    </div>
                    
                    <div className="p-4 border rounded-lg">
                      <h4 className="font-semibold mb-2">custom_fields</h4>
                      <ul className="text-sm space-y-1">
                        <li>• id (uuid, PK)</li>
                        <li>• tenant_id (uuid, FK → tenants)</li>
                        <li>• name (text)</li>
                        <li>• type (text: text|number|select|date|checkbox)</li>
                        <li>• description (text, nullable)</li>
                        <li>• required (boolean)</li>
                        <li>• options (text[], nullable)</li>
                        <li>• default_value (text, nullable)</li>
                      </ul>
                    </div>
                    
                    <div className="p-4 border rounded-lg">
                      <h4 className="font-semibold mb-2">custom_field_values</h4>
                      <ul className="text-sm space-y-1">
                        <li>• id (uuid, PK)</li>
                        <li>• ticket_id (uuid, FK → tickets)</li>
                        <li>• field_id (uuid, FK → custom_fields)</li>
                        <li>• value (text, nullable)</li>
                        <li>• created_at, updated_at</li>
                      </ul>
                    </div>
                  </div>
                </div>

                {/* Support Tables */}
                <div>
                  <h3 className="font-semibold text-lg mb-4">Support Tables</h3>
                  
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="p-4 border rounded-lg">
                      <h4 className="font-semibold mb-2">comments</h4>
                      <ul className="text-sm space-y-1">
                        <li>• id (uuid, PK)</li>
                        <li>• ticket_id (uuid, FK → tickets)</li>
                        <li>• created_by (uuid, FK → profiles)</li>
                        <li>• content (text)</li>
                        <li>• created_at</li>
                      </ul>
                    </div>
                    
                    <div className="p-4 border rounded-lg">
                      <h4 className="font-semibold mb-2">tenant_memberships</h4>
                      <ul className="text-sm space-y-1">
                        <li>• id (uuid, PK)</li>
                        <li>• user_id (uuid, FK → profiles)</li>
                        <li>• tenant_id (uuid, FK → tenants)</li>
                        <li>• role (enum: global_admin, tenant_admin, editor, viewer)</li>
                        <li>• created_at, updated_at</li>
                      </ul>
                    </div>
                  </div>
                </div>

                {/* Database Functions */}
                <div>
                  <h3 className="font-semibold text-lg mb-4">Database Functions</h3>
                  <div className="space-y-3">
                    <div className="p-3 bg-muted/50 rounded">
                      <code className="text-sm">get_dashboard_stats(tenant_id uuid) → json</code>
                      <p className="text-xs text-muted-foreground mt-1">Returns dashboard statistics</p>
                    </div>
                    <div className="p-3 bg-muted/50 rounded">
                      <code className="text-sm">get_tickets_by_status(tenant_id uuid) → json</code>
                      <p className="text-xs text-muted-foreground mt-1">Returns ticket count by status</p>
                    </div>
                    <div className="p-3 bg-muted/50 rounded">
                      <code className="text-sm">get_tickets_by_priority(tenant_id uuid) → json</code>
                      <p className="text-xs text-muted-foreground mt-1">Returns ticket count by priority</p>
                    </div>
                    <div className="p-3 bg-muted/50 rounded">
                      <code className="text-sm">provision_tenant(name, domain, admin_user_id, support_email) → uuid</code>
                      <p className="text-xs text-muted-foreground mt-1">Creates new tenant with default settings</p>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default ApiAndDatabaseSchema;
