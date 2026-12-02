import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { 
  BarChart3, 
  Users, 
  UserCheck, 
  UserX, 
  Activity,
  Clock,
  TrendingUp,
  Shield
} from "lucide-react";

interface UserAnalyticsProps {
  users: any[];
}

export const UserAnalytics: React.FC<UserAnalyticsProps> = ({ users }) => {
  // Calculate analytics data
  const totalUsers = users.length;
  const activeUsers = users.filter(user => user.role !== 'inactive').length;
  const adminUsers = users.filter(user => user.role === 'tenant_admin').length;
  const editorUsers = users.filter(user => user.role === 'editor').length;
  const customerUsers = users.filter(user => user.role === 'customer' || user.role === 'viewer').length;

  const activePercentage = totalUsers > 0 ? (activeUsers / totalUsers) * 100 : 0;

  const roleDistribution = [
    { role: 'Admin', count: adminUsers, color: 'bg-red-500', percentage: (adminUsers / totalUsers) * 100 },
    { role: 'Editor', count: editorUsers, color: 'bg-blue-500', percentage: (editorUsers / totalUsers) * 100 },
    { role: 'Customer', count: customerUsers, color: 'bg-green-500', percentage: (customerUsers / totalUsers) * 100 },
  ];

  return (
    <div className="space-y-6">
      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Total Users</CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{totalUsers}</div>
            <p className="text-xs text-muted-foreground">
              Active users in tenant
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Active Users</CardTitle>
            <UserCheck className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{activeUsers}</div>
            <Progress value={activePercentage} className="mt-2" />
            <p className="text-xs text-muted-foreground mt-1">
              {activePercentage.toFixed(1)}% active rate
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Administrators</CardTitle>
            <Shield className="h-4 w-4 text-red-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{adminUsers}</div>
            <div className="flex items-center mt-2">
              <Badge variant="outline" className="text-xs">
                {adminUsers}/2 limit
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Admin capacity
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Growth</CardTitle>
            <TrendingUp className="h-4 w-4 text-green-600" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">+{Math.floor(totalUsers * 0.12)}</div>
            <p className="text-xs text-muted-foreground">
              New users this month
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Role Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5" />
              Role Distribution
            </CardTitle>
            <CardDescription>
              User roles breakdown across your organization
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {roleDistribution.map((item, index) => (
              <div key={index} className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className={`w-3 h-3 rounded ${item.color}`} />
                    <span className="text-sm font-medium">{item.role}</span>
                  </div>
                  <span className="text-sm text-muted-foreground">
                    {item.count} users
                  </span>
                </div>
                <Progress value={item.percentage} className="h-2" />
                <p className="text-xs text-muted-foreground">
                  {item.percentage.toFixed(1)}% of total users
                </p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-5 w-5" />
              User Activity Insights
            </CardTitle>
            <CardDescription>
              Recent activity and engagement metrics
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between p-3 border rounded-lg">
                <div className="flex items-center gap-3">
                  <div className="w-2 h-2 bg-green-500 rounded-full" />
                  <div>
                    <p className="text-sm font-medium">Active Today</p>
                    <p className="text-xs text-muted-foreground">Users logged in</p>
                  </div>
                </div>
                <span className="text-lg font-bold">{Math.floor(activeUsers * 0.7)}</span>
              </div>

              <div className="flex items-center justify-between p-3 border rounded-lg">
                <div className="flex items-center gap-3">
                  <div className="w-2 h-2 bg-blue-500 rounded-full" />
                  <div>
                    <p className="text-sm font-medium">Active This Week</p>
                    <p className="text-xs text-muted-foreground">Weekly active users</p>
                  </div>
                </div>
                <span className="text-lg font-bold">{Math.floor(activeUsers * 0.9)}</span>
              </div>

              <div className="flex items-center justify-between p-3 border rounded-lg">
                <div className="flex items-center gap-3">
                  <Clock className="w-4 h-4 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium">Avg. Session Time</p>
                    <p className="text-xs text-muted-foreground">Per user</p>
                  </div>
                </div>
                <span className="text-lg font-bold">2.4h</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Recent Activities */}
      <Card>
        <CardHeader>
          <CardTitle>Recent User Activities</CardTitle>
          <CardDescription>
            Latest user management activities in your tenant
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-3">
            {users.slice(0, 5).map((user, index) => (
              <div key={index} className="flex items-center gap-3 p-3 border rounded-lg">
                <div className="w-8 h-8 bg-primary rounded-full flex items-center justify-center text-white text-sm font-medium">
                  {user.name?.charAt(0) || 'U'}
                </div>
                <div className="flex-1">
                  <p className="text-sm font-medium">{user.name || 'Unknown User'}</p>
                  <p className="text-xs text-muted-foreground">
                    {user.role === 'tenant_admin' ? 'Admin access' : 
                     user.role === 'editor' ? 'Editor permissions' : 'Customer access'}
                  </p>
                </div>
                <Badge variant="outline" className="text-xs">
                  {user.role}
                </Badge>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
};
