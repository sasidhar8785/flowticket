import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Users, Activity, Clock, Server, RefreshCw } from 'lucide-react';
import { tenantService, UsageAnalytics } from '@/services/TenantService';

interface RealtimeMetrics {
  tenant_id: string;
  timestamp: string;
  current_usage: {
    users?: number;
    api_calls?: number;
    storage_gb?: number;
    tickets?: number;
  };
  active_sessions: number;
  recent_activities: number;
  status: string;
}

interface EnterpriseAnalyticsProps {
  tenantId?: string;
}

const EnterpriseAnalytics: React.FC<EnterpriseAnalyticsProps> = ({ tenantId }) => {
  const [analytics, setAnalytics] = useState<UsageAnalytics[]>([]);
  const [realtimeMetrics, setRealtimeMetrics] = useState<RealtimeMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [timeRange, setTimeRange] = useState('30');
  const [granularity, setGranularity] = useState<'day' | 'week' | 'month'>('day');

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const endDate = new Date();
      const startDate = new Date(endDate.getTime() - parseInt(timeRange, 10) * 24 * 60 * 60 * 1000);
      const [data, metrics] = await Promise.all([
        tenantService.getUsageAnalytics(tenantId, startDate.toISOString(), endDate.toISOString(), granularity),
        tenantService.getRealtimeMetrics(tenantId),
      ]);
      setAnalytics(data);
      setRealtimeMetrics(metrics && metrics.timestamp ? (metrics as RealtimeMetrics) : null);
    } finally {
      setLoading(false);
    }
  }, [tenantId, timeRange, granularity]);

  useEffect(() => {
    load();
  }, [load]);

  if (!tenantId) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted-foreground">
          Choose a tenant above to see its usage.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-start justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h2 className="text-xl font-semibold">Usage</h2>
          <p className="text-muted-foreground">Activity and usage for the selected tenant.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={timeRange} onValueChange={setTimeRange}>
            <SelectTrigger aria-label="Time range" className="min-h-[44px] w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
            </SelectContent>
          </Select>

          <Select value={granularity} onValueChange={(v) => setGranularity(v as 'day' | 'week' | 'month')}>
            <SelectTrigger aria-label="Group by" className="min-h-[44px] w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="day">Daily</SelectItem>
              <SelectItem value="week">Weekly</SelectItem>
              <SelectItem value="month">Monthly</SelectItem>
            </SelectContent>
          </Select>

          <Button variant="outline" className="min-h-[44px]" onClick={load} disabled={loading}>
            <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      {realtimeMetrics && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Active sessions</CardTitle>
              <Activity className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">{realtimeMetrics.active_sessions ?? 0}</div>
              <p className="text-xs text-muted-foreground">Signed in now</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Recent activity</CardTitle>
              <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">{realtimeMetrics.recent_activities ?? 0}</div>
              <p className="text-xs text-muted-foreground">Events in the last hour</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Users</CardTitle>
              <Users className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">{realtimeMetrics.current_usage?.users ?? 0}</div>
              <p className="text-xs text-muted-foreground">Registered in this tenant</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
              <CardTitle className="text-sm font-medium">Status</CardTitle>
              <Server className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
            </CardHeader>
            <CardContent>
              <Badge variant={realtimeMetrics.status === 'healthy' ? 'default' : 'destructive'}>
                {realtimeMetrics.status}
              </Badge>
              <p className="mt-1 text-xs text-muted-foreground">
                Updated {new Date(realtimeMetrics.timestamp).toLocaleTimeString()}
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Usage by period</CardTitle>
          <CardDescription>Totals reported for each period in the selected range.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div role="status" className="py-8 text-center text-sm text-muted-foreground">Loading usage…</div>
          ) : analytics.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              No usage was recorded for this tenant in the selected range.
            </div>
          ) : (
            <div className="relative overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Period</TableHead>
                    <TableHead className="text-right">Active users</TableHead>
                    <TableHead className="text-right">Tickets created</TableHead>
                    <TableHead className="text-right">Tickets resolved</TableHead>
                    <TableHead className="text-right">API calls</TableHead>
                    <TableHead className="text-right">Storage (GB)</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analytics.map((row) => (
                    <TableRow key={row.period_start}>
                      <TableCell>{new Date(row.period_start).toLocaleDateString()}</TableCell>
                      <TableCell className="text-right">{row.active_users}</TableCell>
                      <TableCell className="text-right">{row.tickets_created}</TableCell>
                      <TableCell className="text-right">{row.tickets_resolved}</TableCell>
                      <TableCell className="text-right">{row.api_calls}</TableCell>
                      <TableCell className="text-right">{Number(row.storage_used_gb).toFixed(2)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default EnterpriseAnalytics;
