
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
  Area,
  AreaChart,
} from "recharts";
import { useAuth } from "@/contexts/AuthContext";
import { useEffectiveTenant } from "@/hooks/useTenant";
import { DashboardService } from '@/services/dashboardService';
import { intelligentOpsService, type IocDashboard } from '@/services/intelligentOpsService';
import { formatHours } from '@/lib/format-metrics';
import { isStaff, isTenantAdmin } from '@/lib/permissions';
import { apiClient } from '@/lib/api-client';
import { usePageTracking } from '@/lib/elastic-apm-rum';
import { 
  Plus, TrendingUp, Users, Clock, AlertCircle, Settings, Building2, Activity,
  Zap, Brain, ShieldCheck, Target, ArrowUpRight, ArrowDownRight, Sparkles,
  CheckCircle2, AlertTriangle, Timer, BarChart3
} from "lucide-react";
import { Link } from "react-router";

interface DashboardStats {
  totalTickets: number;
  openTickets: number;
  closedTickets: number;
  averageResolutionTime: number;
  createdInPeriod: number;
  slaCompliance: number | null;
  periodLabel: string;
}

interface ChartData {
  name: string;
  count: number;
}

interface HealthScoreData {
  overall_score: number;
  status: 'healthy' | 'warning' | 'critical';
  components: {
    sla_compliance: { score: number; weight: number };
    resolution_time: { score: number; weight: number };
    volume_management: { score: number; weight: number };
    workload_balance: { score: number; weight: number };
  };
  trend: { direction: string; change: number };
  timeframe: string;
}

const Dashboard = () => {
  // Track this page in Elastic APM for Service Map
  usePageTracking('Dashboard');
  
  const navigate = useNavigate();
  const { tenantId, tenantName } = useEffectiveTenant();
  
  // Safely get auth context, handle case where it's not available
  const { user } = useAuth();
  const userRole = user?.role;
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dashboardStats, setDashboardStats] = useState<DashboardStats>({
    totalTickets: 0,
    openTickets: 0,
    closedTickets: 0,
    averageResolutionTime: 0,
    createdInPeriod: 0,
    slaCompliance: null,
    periodLabel: 'Last 30 days',
  });
  const [recentTickets, setRecentTickets] = useState<any[]>([]);
  const [ticketsByStatus, setTicketsByStatus] = useState<ChartData[]>([]);
  const [ticketsByPriority, setTicketsByPriority] = useState<ChartData[]>([]);
  const [healthScore, setHealthScore] = useState<HealthScoreData | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [iocDashboard, setIocDashboard] = useState<IocDashboard | null>(null);
  const [dashboardTrends, setDashboardTrends] = useState<{
    recentTickets: number;
    resolutionRate: number;
    ticketsTrend: number;
  }>({ recentTickets: 0, resolutionRate: 0, ticketsTrend: 0 });

  useEffect(() => {
    document.title = "Dashboard | FlowTicket";
    
    if (user) {
      if (tenantId) {
        loadDashboardData();
      } else {
        // User exists but no tenant - show empty dashboard
        setLoading(false);
      }
    }
  }, [tenantId, user]);

  const loadDashboardData = async () => {
    if (!tenantId) {
      setLoading(false);
      return;
    }

    try {
      setLoading(true);
      setHealthLoading(true);
      setLoadError(null);
      
      // Fetch dashboard stats with trends from API
      // Counts and times for the last 30 days come from the shared core metrics, so they match Analytics, Reports,
      // the Operations center and SLA management for the same period.
      const statsResponse = await apiClient.request('/api/dashboard/stats?range=30d');
      const statsData = statsResponse.data || statsResponse;
      
      // Set dashboard stats
      setDashboardStats({
        totalTickets: statsData?.summary?.totalTickets || 0,
        openTickets: statsData?.summary?.openTickets || 0,
        closedTickets: statsData?.summary?.closedTickets || 0,
        averageResolutionTime: statsData?.summary?.averageResolutionHours || 0,
        createdInPeriod: statsData?.summary?.createdInPeriod || 0,
        slaCompliance: statsData?.core?.sla?.resolutionCompliance ?? null,
        periodLabel: statsData?.label || 'Last 30 days',
      });

      // Set trends from real data
      setDashboardTrends({
        recentTickets: statsData?.trends?.recentTickets || 0,
        resolutionRate: statsData?.trends?.resolutionRate || 0,
        ticketsTrend: statsData?.summary?.recentTickets || 0,
      });

      // Fetch recent tickets
      const ticketsResponse = await apiClient.request('/api/dashboard/recent-tickets?limit=5');
      const recentTicketsData = ticketsResponse.data || ticketsResponse;
      setRecentTickets(Array.isArray(recentTicketsData) ? recentTicketsData : []);

      // Fetch status distribution
      const statusResponse = await apiClient.request('/api/dashboard/tickets-by-status');
      const statusData = statusResponse.data || statusResponse;
      const statusChartData = Array.isArray(statusData) ? statusData.map(item => ({
        name: String(item.name || ''),
        count: Number(item.count || 0)
      })) : [];
      setTicketsByStatus(statusChartData);

      // Fetch priority distribution
      const priorityResponse = await apiClient.request('/api/dashboard/tickets-by-priority');
      const priorityData = priorityResponse.data || priorityResponse;
      const priorityChartData = Array.isArray(priorityData) ? priorityData.map(item => ({
        name: String(item.name || ''),
        count: Number(item.count || 0)
      })) : [];
      setTicketsByPriority(priorityChartData);

      // Load health score and operations dashboard data (non-blocking)
      loadHealthScore();
      loadIocDashboard();

    } catch (error) {
      console.error('Error loading dashboard data:', error);
      setLoadError("We couldn't load your dashboard data.");

      // Clear stale values so nothing misleading is shown
      setDashboardStats({
        totalTickets: 0,
        openTickets: 0,
        closedTickets: 0,
        averageResolutionTime: 0,
        createdInPeriod: 0,
        slaCompliance: null,
        periodLabel: 'Last 30 days',
      });
      setRecentTickets([]);
      setTicketsByStatus([]);
      setTicketsByPriority([]);
      
    } finally {
      setLoading(false);
    }
  };

  // Load the health score from the operations center
  const loadHealthScore = async () => {
    try {
      setHealthLoading(true);
      const response = await intelligentOpsService.getHealthScore();
      
      // The service already returns the unwrapped data directly
      if (response && typeof response === 'object') {
        // Map the IOC service shape (HealthScore) to the shape this widget renders.
        const overall = response.overall ?? 0;
        setHealthScore({
          overall_score: overall,
          status: overall >= 80 ? 'healthy' : overall >= 50 ? 'warning' : 'critical',
          components: {
            sla_compliance: { score: response.components?.slaCompliance ?? 0, weight: 30 },
            resolution_time: { score: response.components?.resolution ?? 0, weight: 25 },
            volume_management: { score: response.components?.ticketVolume ?? 0, weight: 25 },
            workload_balance: { score: response.components?.workloadBalance ?? 0, weight: 20 },
          },
          trend: {
            direction: response.trend === 'improving' ? 'up' : response.trend === 'declining' ? 'down' : 'stable',
            change: 0,
          },
          timeframe: '30d',
        });
      }
    } catch (error) {
      console.warn('⚠️ Could not load health score (IOC service may be unavailable):', error);
      // Don't set error state - just leave healthScore as null to show fallback UI
      setHealthScore(null);
    } finally {
      setHealthLoading(false);
    }
  };

  // Capacity and incident snapshot from the operations center (non-blocking; the cards are hidden if it is unavailable)
  const loadIocDashboard = async () => {
    try {
      const response = await intelligentOpsService.getDashboardData();
      setIocDashboard(response && typeof response === 'object' ? response : null);
    } catch (error) {
      console.warn('Could not load the operations snapshot:', error);
      setIocDashboard(null);
    }
  };

  // Helper function to format MTTR (Mean Time To Resolution)
  const formatMTTR = formatHours;

  // Get status color and icon based on health score
  const getHealthStatus = (score: number) => {
    if (score >= 80) return { color: 'green', label: 'Healthy', icon: CheckCircle2 };
    if (score >= 60) return { color: 'yellow', label: 'Warning', icon: AlertTriangle };
    return { color: 'red', label: 'Critical', icon: AlertCircle };
  };

  const statusColors = ['#3b82f6', '#f59e0b', '#10b981', '#6b7280'];

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center space-y-4">
          <div className="animate-spin rounded-full h-12 w-12 border-2 border-muted border-t-primary mx-auto" />
          <p className="text-muted-foreground">Loading dashboard...</p>
        </div>
      </div>
    );
  }

  if (!tenantId) {
    // Special handling for global admin
    if (userRole === 'global_admin') {
      return (
        <div className="space-y-6">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">Global administration</h1>
            <p className="text-muted-foreground">
              Use the tenant switcher in the header to select an organization.
            </p>
          </div>
          
          <div className="bg-primary/5 border border-primary/30 rounded-lg p-4">
            <div className="flex items-start space-x-3">
              <AlertCircle className="h-5 w-5 text-primary mt-0.5" />
              <div>
                <h3 className="font-medium">Global administrator access</h3>
                <p className="text-sm text-muted-foreground mt-1">
                  You have global administrator privileges. Use the tenant switcher in the header to access specific organizations, or visit the tenant management page to oversee all tenants.
                </p>
              </div>
            </div>
          </div>
          
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">System overview</CardTitle>
                <Activity className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold">Full access</div>
                <p className="text-xs text-muted-foreground">
                  Global administrative privileges
                </p>
              </CardContent>
            </Card>
            
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Tenant management</CardTitle>
                <Building2 className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-semibold">All organizations</div>
                <p className="text-xs text-muted-foreground">
                  Create and manage organizations
                </p>
              </CardContent>
            </Card>
            
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <CardTitle className="text-sm font-medium">Quick Actions</CardTitle>
                <Settings className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  <Button variant="outline" size="sm" className="w-full" asChild>
                    <Link to="/tenant-management">Manage organizations</Link>
                  </Button>
                  <Button variant="outline" size="sm" className="w-full" asChild>
                    <Link to="/admin">Admin</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      );
    }
    
    // For regular users without tenant access
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center space-y-4">
          <AlertCircle className="h-12 w-12 text-muted-foreground mx-auto" />
          <div>
            <h2 className="text-xl font-semibold">No workspace access</h2>
            <p className="text-muted-foreground">
              Ask your administrator to add you to a workspace.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const staff = isStaff(user);
  const admin = isTenantAdmin(user);
  const hasTickets = dashboardStats.totalTickets > 0;
  const resolvedCount = dashboardStats.closedTickets;
  const chartTick = { fill: 'hsl(var(--muted-foreground))', fontSize: 12 };
  const chartTooltip = {
    contentStyle: { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 8, color: 'hsl(var(--popover-foreground))' },
    cursor: { fill: 'hsl(var(--muted) / 0.5)' },
  };
  const sentence = (v: string) => (v ? v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ') : v);
  const statusLabelFor = (v: string) => (v === 'waiting' ? 'Waiting for customer' : sentence(v));
  const scoreTone = !healthScore ? '' : healthScore.status === 'healthy' ? 'text-green-700 dark:text-green-400' : healthScore.status === 'warning' ? 'text-amber-700 dark:text-amber-400' : 'text-red-700 dark:text-red-400';

  const stat = (label: string, value: string, hint: string) => (
    <Card>
      <CardContent className="p-5">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-1 text-3xl font-semibold tracking-tight">{value}</p>
        <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );

  const emptyChart = (message: string) => (
    <div className="flex h-[240px] items-center justify-center text-center">
      <p className="max-w-xs text-sm text-muted-foreground">{message}</p>
    </div>
  );

  return (
    <div className="space-y-6">
      {loadError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <span>{loadError} Numbers below may be out of date.</span>
          <Button variant="outline" className="h-11" onClick={loadDashboardData}>Try again</Button>
        </div>
      )}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Dashboard</h1>
          <p className="mt-1 text-muted-foreground">
            {user?.first_name ? `Welcome back, ${user.first_name}. ` : ''}
            {tenantName ? `Here is what is happening at ${tenantName}.` : 'Here is what is happening.'}
          </p>
        </div>
        <Button onClick={() => navigate('/tickets/new')} className="h-11 w-full sm:w-auto">
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          New ticket
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {stat('Total tickets', String(dashboardStats.totalTickets), `All time${dashboardTrends.recentTickets ? ` · ${dashboardTrends.recentTickets} in the last 7 days` : ''}`)}
        {stat('Open now', String(dashboardStats.openTickets), 'Open, in progress or waiting')}
        {stat('Resolved', String(resolvedCount), hasTickets ? `${dashboardStats.periodLabel} · ${dashboardTrends.resolutionRate}% of the ${dashboardStats.createdInPeriod} created` : `${dashboardStats.periodLabel}`)}
        {stat('Average resolution', resolvedCount > 0 ? formatMTTR(dashboardStats.averageResolutionTime) : 'None yet', resolvedCount > 0 ? `${dashboardStats.periodLabel} · creation to resolution` : 'Shown once a ticket is resolved')}
      </div>

      {staff && (
        <Card>
          <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
            {healthLoading ? (
              <div className="space-y-2" role="status" aria-label="Loading health score">
                <div className="h-4 w-40 animate-pulse rounded bg-muted" />
                <div className="h-3 w-60 animate-pulse rounded bg-muted" />
              </div>
            ) : !hasTickets ? (
              <div>
                <h2 className="font-semibold">Operations health</h2>
                <p className="text-sm text-muted-foreground">The score appears once there are tickets to measure.</p>
              </div>
            ) : healthScore ? (
              <>
                <div>
                  <h2 className="font-semibold">Operations health</h2>
                  <p className="text-sm text-muted-foreground">
                    <span className={`font-semibold ${scoreTone}`}>{healthScore.overall_score} out of 100</span>
                    {' · '}
                    {healthScore.status === 'healthy' ? 'Healthy' : healthScore.status === 'warning' ? 'Needs a look' : 'Needs attention'}
                    {' · '}based on the last 30 days of SLA, resolution time, volume and workload
                  </p>
                </div>
                {admin && (
                  <Button variant="outline" className="h-11" onClick={() => navigate('/ops-center')}>
                    <Brain className="mr-2 h-4 w-4" aria-hidden="true" />
                    Operations insights
                  </Button>
                )}
              </>
            ) : (
              <div>
                <h2 className="font-semibold">Operations health</h2>
                <p className="text-sm text-muted-foreground">
                  The score is not available right now.{' '}
                  <Button variant="link" className="h-auto p-0 text-sm" onClick={() => loadHealthScore()}>Try again</Button>
                </p>
              </div>
            )}
          </CardContent>
        </Card>
      )}


      {staff && iocDashboard && hasTickets && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Card>
            <CardContent className="p-5">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Users className="h-4 w-4" aria-hidden="true" />
                Team capacity
              </div>
              <p className="mt-1 text-lg font-semibold capitalize">{iocDashboard.capacity_status.status}</p>
              <p className="text-xs text-muted-foreground">
                {iocDashboard.capacity_status.active_agents} active {iocDashboard.capacity_status.active_agents === 1 ? 'agent' : 'agents'} on {iocDashboard.capacity_status.open_tickets} open tickets
                {iocDashboard.capacity_status.active_agents > 0 ? ` (${iocDashboard.capacity_status.tickets_per_agent} each)` : ''}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                Urgent tickets
              </div>
              <p className={`mt-1 text-lg font-semibold ${iocDashboard.critical_incidents > 0 ? 'text-red-700 dark:text-red-400' : ''}`}>
                {iocDashboard.active_incidents} open
              </p>
              <p className="text-xs text-muted-foreground">
                {iocDashboard.critical_incidents > 0 ? `${iocDashboard.critical_incidents} critical, the rest high priority` : 'High priority, none critical'}
                {iocDashboard.active_anomalies > 0 ? ` · ${iocDashboard.active_anomalies} unusual ${iocDashboard.active_anomalies === 1 ? 'pattern' : 'patterns'} detected` : ''}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-5">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Activity className="h-4 w-4" aria-hidden="true" />
                Service performance
              </div>
              <p className={`mt-1 text-lg font-semibold ${scoreTone}`}>{healthScore ? (healthScore.status === 'healthy' ? 'On track' : healthScore.status === 'warning' ? 'Watch closely' : 'Needs attention') : 'Not available'}</p>
              <p className="text-xs text-muted-foreground">
                {healthScore ? `${dashboardStats.periodLabel}: ${dashboardStats.slaCompliance == null ? 'SLA not tracked yet' : `${Math.round(dashboardStats.slaCompliance)}% within SLA`} · average resolution ${resolvedCount > 0 ? formatMTTR(dashboardStats.averageResolutionTime) : 'none yet'}` : 'Try again in a moment'}
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle>Recent tickets</CardTitle>
                <CardDescription>The latest tickets in your workspace</CardDescription>
              </div>
              <Button variant="ghost" className="h-11" onClick={() => navigate('/tickets')}>
                View all
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {recentTickets.length > 0 ? (
              <div className="space-y-2">
                {recentTickets.map((ticket, index) => (
                  <div
                    key={ticket.id || index}
                    role="link"
                    tabIndex={0}
                    className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => navigate(`/tickets/${ticket.id}`)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(`/tickets/${ticket.id}`); } }}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{ticket.title}</p>
                      <p className="text-xs text-muted-foreground">
                        {statusLabelFor(ticket.status)} · {sentence(ticket.priority)} priority
                      </p>
                    </div>
                    <div className="shrink-0 text-xs text-muted-foreground">
                      {new Date(ticket.created_at).toLocaleDateString()}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="py-8 text-center">
                <p className="font-medium">No tickets yet</p>
                <p className="mt-1 text-sm text-muted-foreground">Tickets you create or receive will show up here.</p>
                <Button className="mt-4 h-11" onClick={() => navigate('/tickets/new')}>
                  Create your first ticket
                </Button>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tickets by status</CardTitle>
            <CardDescription>How tickets are spread across statuses</CardDescription>
          </CardHeader>
          <CardContent>
            {ticketsByStatus.length > 0 ? (
              <div className="h-[240px]" role="img" aria-label={`Tickets by status: ${ticketsByStatus.map((d) => `${statusLabelFor(d.name)} ${d.count}`).join(', ')}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={ticketsByStatus.map((d) => ({ ...d, label: statusLabelFor(d.name) }))} layout="vertical" margin={{ left: 8, right: 16 }}>
                    <XAxis type="number" allowDecimals={false} tick={chartTick} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="label" width={140} tick={chartTick} axisLine={false} tickLine={false} />
                    <Tooltip {...chartTooltip} />
                    <Bar dataKey="count" name="Tickets" fill="hsl(var(--primary))" radius={[0, 4, 4, 0]} barSize={20} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : emptyChart('Statuses appear here once there are tickets.')}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Tickets by priority</CardTitle>
            <CardDescription>How tickets are spread across priorities</CardDescription>
          </CardHeader>
          <CardContent>
            {ticketsByPriority.length > 0 ? (
              <div className="h-[240px]" role="img" aria-label={`Tickets by priority: ${ticketsByPriority.map((d) => `${sentence(d.name)} ${d.count}`).join(', ')}`}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={ticketsByPriority.map((d) => ({ ...d, label: sentence(d.name) }))} margin={{ left: -16, right: 8 }}>
                    <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="label" tick={chartTick} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} tick={chartTick} axisLine={false} tickLine={false} />
                    <Tooltip {...chartTooltip} />
                    <Bar dataKey="count" name="Tickets" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} maxBarSize={48} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : emptyChart('Priorities appear here once there are tickets.')}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Shortcuts</CardTitle>
            <CardDescription>Common places to go next</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <Button variant="outline" className="h-11 w-full justify-start" onClick={() => navigate('/tickets/new')}>
              <Plus className="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              Create a ticket
            </Button>
            <Button variant="outline" className="h-11 w-full justify-start" onClick={() => navigate('/kanban')}>
              <BarChart3 className="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
              Open the kanban board
            </Button>
            {staff && (
              <Button variant="outline" className="h-11 w-full justify-start" onClick={() => navigate('/reports')}>
                <TrendingUp className="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                See reports
              </Button>
            )}
            {admin && (
              <Button variant="outline" className="h-11 w-full justify-start" onClick={() => navigate('/ops-center')}>
                <Brain className="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                Operations center
              </Button>
            )}
            {admin && (
              <Button variant="outline" className="h-11 w-full justify-start" onClick={() => navigate('/security-center')}>
                <ShieldCheck className="mr-2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                Security center
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
};

export default Dashboard;
