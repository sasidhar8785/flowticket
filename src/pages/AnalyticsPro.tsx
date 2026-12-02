import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/common/appToast';
import { 
  TrendingUp, 
  Users, 
  Clock, 
  CheckCircle, 
  AlertTriangle, 
  BarChart3,
  PieChart,
  Activity,
  Target,
  Calendar,
  Download,
  RefreshCw
} from 'lucide-react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, BarChart, Bar, PieChart as RechartsPieChart, Cell, Area, AreaChart, Pie } from 'recharts';
import { analyticsProService, DashboardMetrics, TrendData, TicketAnalytics, SLAMetrics, UserProductivity } from '@/services/AnalyticsProService';
import { formatHours } from '@/lib/format-metrics';
import { formatDistanceToNow } from 'date-fns';
import { getErrorMessage } from '@/lib/form-errors';

// Live counts, forecasts and anomaly detection (advanced analytics service) load only when the tab is opened.
const AdvancedAnalyticsDashboard = React.lazy(() => import('@/components/analytics/AdvancedAnalyticsDashboard'));

// Color schemes for charts
const TOOLTIP_STYLE = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 8,
  color: 'hsl(var(--card-foreground))',
};

const CHART_COLORS = {
  primary: '#3b82f6',
  secondary: '#8b5cf6',
  success: '#10b981',
  warning: '#f59e0b',
  danger: '#ef4444',
  info: '#06b6d4'
};

const PIE_COLORS = ['#3b82f6', '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#84cc16', '#f97316'];

interface KPICardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  icon: React.ReactNode;
  trend?: {
    value: number;
    isPositive: boolean;
  };
  color?: 'blue' | 'green' | 'yellow' | 'red' | 'purple';
}

const KPICard: React.FC<KPICardProps> = ({ title, value, subtitle, icon, trend, color = 'blue' }) => {
  const colorClasses = {
    blue: 'bg-primary/10 text-primary',
    green: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
    yellow: 'bg-amber-500/10 text-amber-700 dark:text-amber-400',
    red: 'bg-destructive/10 text-destructive',
    purple: 'bg-muted text-muted-foreground'
  };

  return (
    <Card className="relative overflow-hidden">
      <CardContent className="p-6">
        <div className="flex items-center justify-between">
          <div className="space-y-2">
            <p className="text-sm font-medium text-muted-foreground">{title}</p>
            <p className="text-3xl font-semibold">{value}</p>
            {subtitle && (
              <p className="text-xs text-muted-foreground">{subtitle}</p>
            )}
            {trend && (
              <div className={`flex items-center text-xs ${trend.isPositive ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'}`}>
                <TrendingUp className={`h-3 w-3 mr-1 ${trend.isPositive ? '' : 'transform rotate-180'}`} />
                {Math.abs(trend.value)}% from last period
              </div>
            )}
          </div>
          <div className={`p-3 rounded-lg ${colorClasses[color]}`}>
            {icon}
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

const PERIOD_LABELS: Record<string, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '90d': 'Last 90 days',
  '1y': 'Last 12 months',
};

// 'YYYY-MM-DD' -> '30 Nov' (read as a calendar date, never shifted by the viewer's time zone)
const formatDay = (value: string | number) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!m) return String(value);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

export default function AnalyticsPro() {
  // State management
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState('30d');
  const [activeTab, setActiveTab] = useState('overview');
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const periodLabel = PERIOD_LABELS[period] ?? 'Last 30 days';

  // Data state
  const [dashboardMetrics, setDashboardMetrics] = useState<DashboardMetrics | null>(null);
  const [trendData, setTrendData] = useState<{ trends: TrendData[]; period: string; totalDataPoints: number } | null>(null);
  const [ticketAnalytics, setTicketAnalytics] = useState<TicketAnalytics | null>(null);
  const [slaMetrics, setSlaMetrics] = useState<SLAMetrics | null>(null);
  const [productivity, setProductivity] = useState<UserProductivity | null>(null);

  // Load all analytics data
  const loadAnalyticsData = async (showToast: boolean = true) => {
    try {
      setRefreshing(true);
      setLoadError(null);

      const [dashboard, trends, tickets, sla, users] = await Promise.all([
        analyticsProService.getDashboardMetrics(period),
        analyticsProService.getTrendData(period),
        analyticsProService.getTicketAnalytics(period),
        analyticsProService.getSLAMetrics(period),
        analyticsProService.getUserProductivity(period)
      ]);

      setDashboardMetrics(dashboard);
      setTrendData(trends);
      setTicketAnalytics(tickets);
      setSlaMetrics(sla);
      setProductivity(users);

      if (showToast) {
        toast.success('Analytics refreshed');
      }

    } catch (error: any) {
      console.error('AnalyticsPro: Error loading analytics data:', error);
      setLoadError(getErrorMessage(error, "Couldn't load analytics."));
      toast.error("Couldn't load analytics", 'Try again in a moment.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Load data on component mount and period change
  useEffect(() => {
    loadAnalyticsData(false);
  }, [period]);

  // Handle period change
  const handlePeriodChange = (newPeriod: string) => {
    setPeriod(newPeriod);
  };

  // Handle refresh
  const handleRefresh = () => {
    loadAnalyticsData(true);
  };

  // Export the currently loaded analytics as a JSON file
  const handleExport = () => {
    if (!dashboardMetrics && !trendData && !ticketAnalytics && !slaMetrics && !productivity) {
      toast.error('Nothing to export', 'Load some analytics data first.');
      return;
    }
    const payload = {
      exportedAt: new Date().toISOString(),
      period,
      dashboardMetrics,
      trendData,
      ticketAnalytics,
      slaMetrics,
      productivity,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `analytics-${period}-${new Date().toISOString().split('T')[0]}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success('Export ready', 'The analytics file was saved.');
  };

  // Loading skeleton
  if (loading) {
    return (
      <div className="space-y-6" role="status" aria-label="Loading analytics">
        <div className="flex justify-between items-center">
          <div>
            <Skeleton className="h-8 w-48 mb-2" />
            <Skeleton className="h-4 w-96" />
          </div>
          <Skeleton className="h-10 w-32" />
        </div>
        
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {[...Array(4)].map((_, i) => (
            <Card key={i}>
              <CardContent className="p-6">
                <Skeleton className="h-20 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
        
        <Card>
          <CardContent className="p-6">
            <Skeleton className="h-80 w-full" />
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Analytics</h1>
          <p className="text-muted-foreground">
            Ticket volume, resolution times, SLA compliance and team workload.
          </p>
        </div>
        
        <div className="flex flex-wrap items-center gap-2">
          <Select value={period} onValueChange={handlePeriodChange}>
            <SelectTrigger aria-label="Period" className="min-h-[44px] w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7d">Last 7 days</SelectItem>
              <SelectItem value="30d">Last 30 days</SelectItem>
              <SelectItem value="90d">Last 90 days</SelectItem>
              <SelectItem value="1y">Last 12 months</SelectItem>
            </SelectContent>
          </Select>
          
          <Button
            onClick={handleRefresh}
            disabled={refreshing}
            variant="outline"
            className="min-h-[44px]"
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          
          <Button onClick={handleExport} variant="outline" className="min-h-[44px]">
            <Download className="h-4 w-4 mr-2" />
            Export
          </Button>
        </div>
      </div>

      {/* KPI Overview */}
      {dashboardMetrics ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <KPICard
            title="Total tickets"
            value={dashboardMetrics.totalTickets?.toLocaleString() || '0'}
            subtitle={`Created in the ${periodLabel.toLowerCase()}`}
            icon={<BarChart3 className="h-6 w-6" />}
            color="blue"
          />
          
          <KPICard
            title="Resolution rate"
            value={`${dashboardMetrics.resolutionRate || 0}%`}
            subtitle={`${dashboardMetrics.resolvedTickets || 0} of ${dashboardMetrics.totalTickets || 0} resolved · ${periodLabel}`}
            icon={<CheckCircle className="h-6 w-6" />}
            color="green"
          />
          
          <KPICard
            title="Average resolution time"
            value={dashboardMetrics.resolvedTickets > 0 ? formatHours(dashboardMetrics.avgResolutionTime) : 'None yet'}
            subtitle={`Median ${formatHours(dashboardMetrics.medianResolutionTime ?? 0)} · ${periodLabel}`}
            icon={<Clock className="h-6 w-6" />}
            color="yellow"
          />
          
          <KPICard
            title="SLA compliance"
            value={`${dashboardMetrics.slaCompliance || 0}%`}
            subtitle={`Resolution targets met · ${periodLabel}`}
            icon={<Target className="h-6 w-6" />}
            color={(dashboardMetrics.slaCompliance || 0) >= 90 ? 'green' : (dashboardMetrics.slaCompliance || 0) >= 70 ? 'yellow' : 'red'}
          />
        </div>
      ) : (
        <Card>
          <CardContent className="space-y-3 py-8 text-center">
            <p role="alert" className="text-sm text-destructive">{loadError || "Analytics aren't available right now."}</p>
            <Button variant="outline" className="min-h-[44px]" onClick={handleRefresh} disabled={refreshing}>Try again</Button>
          </CardContent>
        </Card>
      )}

      {/* Detailed Analytics Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="overview" className="min-h-[44px]">Overview</TabsTrigger>
          <TabsTrigger value="trends" className="min-h-[44px]">Trends</TabsTrigger>
          <TabsTrigger value="tickets" className="min-h-[44px]">Tickets</TabsTrigger>
          <TabsTrigger value="sla" className="min-h-[44px]">SLA</TabsTrigger>
          <TabsTrigger value="productivity" className="min-h-[44px]">Team</TabsTrigger>
          <TabsTrigger value="live" className="min-h-[44px]">Live and forecasts</TabsTrigger>
        </TabsList>

        {/* Overview Tab */}
        <TabsContent value="overview" className="space-y-6">
          {trendData && trendData.trends && trendData.trends.length > 0 ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center">
                  <Activity className="h-5 w-5 mr-2" aria-hidden="true" />
                  Ticket volume
                </CardTitle>
                <CardDescription>
                  Tickets created each day and how many of them are resolved ({periodLabel.toLowerCase()}).
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={350}>
                  <AreaChart data={trendData.trends}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tickFormatter={formatDay} minTickGap={24} />
                    <YAxis allowDecimals={false} />
                    <Tooltip contentStyle={TOOLTIP_STYLE} labelFormatter={formatDay} />
                    <Legend />
                    <Area
                      type="monotone"
                      dataKey="created"
                      stroke={CHART_COLORS.primary}
                      fill={CHART_COLORS.primary}
                      fillOpacity={0.6}
                      name="Created"
                    />
                    <Area
                      type="monotone"
                      dataKey="resolved"
                      stroke={CHART_COLORS.success}
                      fill={CHART_COLORS.success}
                      fillOpacity={0.6}
                      name="Resolved"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-6">
                <div className="text-center py-12 text-muted-foreground">
                  <Activity className="h-10 w-10 mx-auto mb-4" aria-hidden="true" />
                  <p className="text-lg font-semibold mb-2">No ticket data yet</p>
                  <p>No tickets were found for the selected period.</p>
                </div>
              </CardContent>
            </Card>
          )}

          {ticketAnalytics && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>Tickets by priority</CardTitle>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={300}>
                    <RechartsPieChart>
                      <Pie
                        data={ticketAnalytics.priorityDistribution}
                        cx="50%"
                        cy="50%"
                        labelLine={false}
                        label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`}
                        outerRadius={80}
                        fill="#8884d8"
                        dataKey="count"
                        nameKey="priority"
                      >
                        {ticketAnalytics.priorityDistribution.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                        ))}
                      </Pie>
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                    </RechartsPieChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Tickets by status</CardTitle>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart data={ticketAnalytics.statusDistribution}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="status" tickFormatter={(v: string) => (v === 'waiting' ? 'Waiting' : String(v).charAt(0).toUpperCase() + String(v).slice(1).replace(/_/g, ' '))} />
                      <YAxis />
                      <Tooltip contentStyle={TOOLTIP_STYLE} />
                      <Bar dataKey="count" fill={CHART_COLORS.primary} />
                    </BarChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>

        {/* Trends Tab */}
        <TabsContent value="trends" className="space-y-6">
          {trendData && (
            <Card>
              <CardHeader>
                <CardTitle>Trends</CardTitle>
                <CardDescription>
                  Created, resolved, open and urgent tickets over time.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={400}>
                  <LineChart data={trendData.trends}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" tickFormatter={formatDay} minTickGap={24} />
                    <YAxis />
                    <Tooltip contentStyle={TOOLTIP_STYLE} />
                    <Legend />
                    <Line type="monotone" dataKey="created" stroke={CHART_COLORS.primary} name="Created" strokeWidth={2} />
                    <Line type="monotone" dataKey="resolved" stroke={CHART_COLORS.success} name="Resolved" strokeWidth={2} />
                    <Line type="monotone" dataKey="open" stroke={CHART_COLORS.warning} name="Open" strokeWidth={2} />
                    <Line type="monotone" dataKey="urgent" stroke={CHART_COLORS.danger} name="Urgent" strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Tickets Tab */}
        <TabsContent value="tickets" className="space-y-6">
          {ticketAnalytics && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle>Tickets by category</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      {ticketAnalytics.categoryDistribution.map((item, index) => (
                        <div key={item.category} className="flex items-center justify-between">
                          <span className="text-sm font-medium">{item.category}</span>
                          <div className="flex items-center gap-2">
                            <Progress 
                              value={(item.count / Math.max(...ticketAnalytics.categoryDistribution.map(c => c.count))) * 100} 
                              className="w-24 h-2" 
                            />
                            <span className="text-sm text-muted-foreground">{item.count}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Resolution time by priority</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={300}>
                      <BarChart data={ticketAnalytics.resolutionTimeByPriority}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="priority" />
                        <YAxis label={{ value: 'Hours', angle: -90, position: 'insideLeft' }} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(value) => [`${value}h`, 'Average resolution time']} />
                        <Bar dataKey="avgHours" fill={CHART_COLORS.secondary} />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </TabsContent>

        {/* SLA Tab */}
        <TabsContent value="sla" className="space-y-6">
          {slaMetrics && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle>SLA compliance by priority</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      {slaMetrics.complianceByPriority.map((item) => (
                        <div key={item.priority} className="space-y-2">
                          <div className="flex justify-between items-center">
                            <span className="text-sm font-medium capitalize">{item.priority}</span>
                            <Badge variant={item.compliance >= 90 ? 'default' : item.compliance >= 70 ? 'secondary' : 'destructive'}>
                              {item.compliance}%
                            </Badge>
                          </div>
                          <Progress value={item.compliance} className="h-2" />
                          <div className="flex justify-between text-xs text-muted-foreground">
                            <span>{item.met} met of {item.total}</span>
                            {item.avgMarginHours && (
                              <span>Average margin {item.avgMarginHours}h</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>SLA compliance over time</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={300}>
                      <LineChart data={slaMetrics.trends}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="date" tickFormatter={formatDay} minTickGap={24} />
                        <YAxis domain={[0, 100]} label={{ value: '%', angle: -90, position: 'insideLeft' }} />
                        <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(value) => [`${value}%`, 'Compliance']} />
                        <Line type="monotone" dataKey="compliance" stroke={CHART_COLORS.success} strokeWidth={2} />
                      </LineChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </TabsContent>

        {/* Productivity Tab */}
        <TabsContent value="productivity" className="space-y-6">
          {productivity && (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center">
                  <Users className="h-5 w-5 mr-2" aria-hidden="true" />
                  Team workload ({productivity.totalUsers} members)
                </CardTitle>
                <CardDescription>
                  Tickets handled and resolved by each team member in the selected period.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="space-y-4">
                  {productivity.users.map((user) => (
                    <div key={user.userId} className="border rounded-lg p-4 space-y-3">
                      <div className="flex justify-between items-start">
                        <div>
                          <h4 className="font-medium">{user.userName}</h4>
                          <p className="text-sm text-muted-foreground">{user.userEmail}</p>
                        </div>
                        <Badge variant="outline">
                          {user.resolutionRate}% resolved
                        </Badge>
                      </div>
                      
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                        <div>
                          <span className="text-muted-foreground">Handled</span>
                          <p className="font-medium">{user.ticketsHandled}</p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Resolved</span>
                          <p className="font-medium">{user.ticketsResolved}</p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">Average time</span>
                          <p className="font-medium">{user.avgResolutionHours ? `${user.avgResolutionHours}h` : '—'}</p>
                        </div>
                        <div>
                          <span className="text-muted-foreground">SLA</span>
                          <p className="font-medium">{user.slaCompliance}%</p>
                        </div>
                      </div>
                      
                      <div className="space-y-2">
                        <div className="flex justify-between text-xs">
                          <span>Resolution rate</span>
                          <span>{user.resolutionRate}%</span>
                        </div>
                        <Progress value={user.resolutionRate} className="h-1" />
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Live counts, chart builder, forecasts, anomalies */}
        <TabsContent value="live" className="space-y-6">
          {activeTab === 'live' && (
            <React.Suspense fallback={<Skeleton className="h-64 w-full" />}>
              <AdvancedAnalyticsDashboard />
            </React.Suspense>
          )}
        </TabsContent>
      </Tabs>

      {/* Footer Info */}
      {dashboardMetrics && (
        <Card className="bg-muted/50">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <div className="flex items-center gap-4">
                <span>{periodLabel}</span>
                <span>•</span>
                <span>{dashboardMetrics.activeUsers} active users</span>
              </div>
              <div className="flex items-center gap-1">
                <Calendar className="h-3 w-3" aria-hidden="true" />
                <span>Updated {formatDistanceToNow(new Date(dashboardMetrics.lastUpdated))} ago</span>
              </div>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
