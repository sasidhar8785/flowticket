import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { Link } from 'react-router';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { AlertTriangle, CheckCircle2, Eye, Globe, Laptop, Loader2, Plus, RefreshCw, ScanSearch, ShieldCheck, Trash2 } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/components/common/appToast';
import { getErrorMessage } from '@/lib/form-errors';
import { SecurityEventsList } from '@/components/security/SecurityEventsList';

type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

// Rows come straight from the gateway's security_events table.
interface SecurityEventRow {
  id: string;
  event_type: string;
  user_id?: string | null;
  ip_address?: string | null;
  risk_level?: RiskLevel | string | null;
  details?: unknown;
  created_at: string;
}

interface RiskStatistics {
  total_events_24h: number;
  by_level: Partial<Record<RiskLevel, number>>;
}

// GET /api/security/dashboard (zero-trust gateway). Every figure is computed from this organization's own records.
interface SecurityDashboard {
  security_score: number;
  risk_statistics: RiskStatistics;
  device_statistics: { total_devices: number; trusted_devices: number; new_devices_24h: number };
  mfa_statistics: { mfa_enabled_users: number; total_users?: number; mfa_challenges_24h: number; mfa_success_rate: number | null };
  threat_summary: {
    active_threats: Array<{ type: string; severity: string; description: string; created_at?: string }>;
    recommendations: string[];
  };
}

// GET /api/security/compliance-report: sign-in statistics and event counts of the last 30 days
interface ActivityReport {
  period: { start: string; end: string };
  summary: { total_events: number; critical_events: number; high_risk_events: number };
  login_statistics: { total_logins: string; failed_logins: string; unique_users: string };
  event_breakdown: Array<{ event_type: string; risk_level: string; count: string }>;
}

// GET /api/security/threats (security hardening service): recorded security incidents
interface ThreatSummary {
  timeRange: string;
  threats: Array<{ threat_type: string; severity: string; occurrences: string; last_occurrence: string; source_ips: string[] | null }>;
  attackingSources: Array<{ source_ip: string; attack_count: string; threat_types: string[] }>;
}

// POST /api/security/scan (security hardening service)
interface ScanReport {
  scanId: string;
  scanType: string;
  timestamp: string;
  summary: { overallRisk: string; criticalIssues: number; highIssues: number; mediumIssues: number; lowIssues: number };
  vulnerabilities: Record<string, { detected: boolean; count: number; severity: string }>;
  recommendations: Array<{ type: string; message: string; action: string }>;
}

interface IpReputation {
  ip: string;
  reputation: { risk_level: string; reasons: string[]; geo?: { country?: string; city?: string } | null };
}

// GET /api/security/devices (zero-trust gateway): browsers registered at sign-in
interface DeviceRow {
  id: string;
  device_info: { userAgent?: string; platform?: string; timezone?: string; screen?: string } | null;
  ip_address: string | null;
  geo_location: { country?: string; city?: string } | null;
  trust_level: string;
  last_seen: string | null;
  created_at: string;
  user_name: string | null;
  user_email: string | null;
}

// GET /api/security/compliance-report?framework=
interface ComplianceControl { control: string; description: string; status: 'met' | 'attention'; evidence: string }
interface ComplianceReport extends ActivityReport { framework: string; compliance_controls: ComplianceControl[] }

// GET /api/tenant/security: the policy that sign-in and sessions are checked against
interface SecurityPolicy {
  two_factor_required: boolean;
  ip_whitelist: string[];
  session_timeout_minutes: number;
  max_session_age_hours: number;
  password_policy: { min_length: number; require_uppercase: boolean; require_lowercase: boolean; require_numbers: boolean; require_symbols: boolean; history_count: number };
  audit_log_retention_days: number;
  is_default?: boolean;
}

const describeBrowser = (ua?: string) => {
  if (!ua) return 'Unknown browser';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
};

const SCAN_CHECKS: Record<string, { label: string; hint: string }> = {
  sqlInjection: { label: 'SQL injection attempts', hint: 'Injection payloads in activity of the last 24 hours' },
  xssAttacks: { label: 'Script injection in tickets', hint: 'Tickets created in the last 24 hours with script tags' },
  authenticationThreats: { label: 'Failed sign-ins', hint: 'More than 10 failures in the last hour' },
  privilegeEscalation: { label: 'Role changes', hint: 'Role changes in the last 24 hours' },
  dataExfiltration: { label: 'Bulk exports', hint: 'Mass downloads in the last 24 hours' },
  weakPasswords: { label: 'Weak password storage', hint: 'Accounts without a modern password hash (full scan)' },
  staleSessions: { label: 'Stale sessions', hint: 'Active sessions idle for over 30 days' },
};

const INCIDENT_TYPES = [
  ['phishing', 'Phishing'],
  ['malware', 'Malware'],
  ['brute_force', 'Password guessing'],
  ['unauthorized_access', 'Unauthorized access'],
  ['data_exposure', 'Data exposure'],
  ['other', 'Something else'],
] as const;

const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const RISK_STYLES: Record<string, string> = {
  critical: 'border-destructive/30 bg-destructive/10 text-destructive',
  high: 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400',
  medium: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400',
  low: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400',
};

const labelize = (value: string) => {
  const text = (value || '').replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export default function ZeroTrustSecurity() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<SecurityEventRow[]>([]);
  const [stats, setStats] = useState<RiskStatistics | null>(null);
  const [dashboard, setDashboard] = useState<SecurityDashboard | null>(null);
  const [activity, setActivity] = useState<ActivityReport | null>(null);
  const [tab, setTab] = useState('overview');

  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [deviceBusy, setDeviceBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<DeviceRow | null>(null);

  const [framework, setFramework] = useState('general');
  const [compliance, setCompliance] = useState<ComplianceReport | null>(null);
  const [complianceError, setComplianceError] = useState<string | null>(null);
  const [complianceLoading, setComplianceLoading] = useState(false);

  const [policy, setPolicy] = useState<SecurityPolicy | null>(null);
  const [policyError, setPolicyError] = useState<string | null>(null);

  const [threatRange, setThreatRange] = useState('30d');
  const [threats, setThreats] = useState<ThreatSummary | null>(null);
  const [threatsError, setThreatsError] = useState<string | null>(null);
  const [threatsLoading, setThreatsLoading] = useState(false);

  const [scanType, setScanType] = useState<'quick' | 'full'>('quick');
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<ScanReport | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);

  const [ipInput, setIpInput] = useState('');
  const [ipChecking, setIpChecking] = useState(false);
  const [ipResult, setIpResult] = useState<IpReputation | null>(null);
  const [ipError, setIpError] = useState<string | null>(null);

  const [reportOpen, setReportOpen] = useState(false);
  const [incidentType, setIncidentType] = useState<string>('phishing');
  const [incidentSeverity, setIncidentSeverity] = useState<string>('medium');
  const [incidentText, setIncidentText] = useState('');
  const [incidentSystems, setIncidentSystems] = useState('');
  const [reporting, setReporting] = useState(false);
  const [eventsRefreshKey, setEventsRefreshKey] = useState(0);
  const [selected, setSelected] = useState<SecurityEventRow | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) { setRefreshing(true); setEventsRefreshKey((k) => k + 1); }
    try {
      const [eventsRes, dashboardRes, activityRes] = await Promise.all([
        apiClient.get('/api/security/events?limit=100'),
        apiClient.get('/api/security/dashboard'),
        // sign-in statistics are a bonus: the page still works without them
        apiClient.get('/api/security/compliance-report').catch(() => null),
      ]);
      setEvents(Array.isArray(eventsRes?.events) ? eventsRes.events : []);
      setDashboard(dashboardRes?.dashboard ?? null);
      setStats(dashboardRes?.dashboard?.risk_statistics ?? null);
      setActivity(activityRes?.report ?? null);
      setError(null);
      if (isRefresh) toast.success('Security events refreshed');
    } catch (err) {
      console.error('Error loading security events:', err);
      setError(getErrorMessage(err, "Couldn't load security events."));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const loadThreats = useCallback(async (range: string) => {
    setThreatsLoading(true);
    setThreatsError(null);
    try {
      setThreats(await apiClient.get<ThreatSummary>('/api/security/threats', { params: { range } }));
    } catch (e) {
      setThreatsError(errText(e, "Couldn't load recorded threats."));
    } finally {
      setThreatsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'threats') void loadThreats(threatRange);
  }, [tab, threatRange, loadThreats]);

  const loadDevices = useCallback(async () => {
    setDevicesError(null);
    try {
      const res = await apiClient.get('/api/security/devices');
      setDevices(Array.isArray(res?.devices) ? res.devices : []);
    } catch (e) {
      setDevicesError(errText(e, "Couldn't load devices."));
    }
  }, []);

  const loadCompliance = useCallback(async (fw: string) => {
    setComplianceLoading(true);
    setComplianceError(null);
    try {
      const res = await apiClient.get('/api/security/compliance-report', { params: { framework: fw } });
      setCompliance(res?.report ?? null);
    } catch (e) {
      setComplianceError(errText(e, "Couldn't build the report."));
    } finally {
      setComplianceLoading(false);
    }
  }, []);

  const loadPolicy = useCallback(async () => {
    setPolicyError(null);
    try {
      setPolicy(await apiClient.get<SecurityPolicy>('/api/tenant/security'));
    } catch (e) {
      setPolicyError(errText(e, "Couldn't load the security policy."));
    }
  }, []);

  useEffect(() => {
    if (tab === 'devices') void loadDevices();
    if (tab === 'policies') void loadPolicy();
  }, [tab, loadDevices, loadPolicy]);

  useEffect(() => {
    if (tab === 'compliance') void loadCompliance(framework);
  }, [tab, framework, loadCompliance]);

  const setTrust = async (device: DeviceRow, level: 'trusted' | 'new') => {
    setDeviceBusy(device.id);
    try {
      await apiClient.post(`/api/security/devices/${encodeURIComponent(device.id)}/trust`, { trust_level: level });
      setDevices((prev) => (prev ?? []).map((d) => (d.id === device.id ? { ...d, trust_level: level } : d)));
      toast.success(level === 'trusted' ? 'Device trusted' : 'Device no longer trusted');
    } catch (e) {
      toast.error("Couldn't update the device", errText(e, 'Try again.'));
    } finally {
      setDeviceBusy(null);
    }
  };

  const removeDevice = async () => {
    if (!removing) return;
    const device = removing;
    setDeviceBusy(device.id);
    try {
      await apiClient.delete(`/api/security/devices/${encodeURIComponent(device.id)}`);
      setDevices((prev) => (prev ?? []).filter((d) => d.id !== device.id));
      toast.success('Device removed');
    } catch (e) {
      toast.error("Couldn't remove the device", errText(e, 'Try again.'));
    } finally {
      setDeviceBusy(null);
      setRemoving(null);
    }
  };

  const runScan = async () => {
    setScanning(true);
    setScanError(null);
    try {
      setScan(await apiClient.post<ScanReport>('/api/security/scan', { scan_type: scanType }));
    } catch (e) {
      setScanError(errText(e, "The scan couldn't run."));
    } finally {
      setScanning(false);
    }
  };

  const checkIp = async () => {
    setIpChecking(true);
    setIpError(null);
    try {
      const res = await apiClient.get<IpReputation>('/api/security/check-ip', { params: ipInput.trim() ? { ip: ipInput.trim() } : {} });
      setIpResult(res);
    } catch (e) {
      setIpResult(null);
      setIpError(errText(e, "Couldn't check that address."));
    } finally {
      setIpChecking(false);
    }
  };

  const reportIncident = async () => {
    setReporting(true);
    try {
      await apiClient.post('/api/security/incident', {
        incident_type: incidentType,
        severity: incidentSeverity,
        description: incidentText.trim(),
        affected_systems: incidentSystems.split(',').map((x) => x.trim()).filter(Boolean),
      });
      toast.success('Incident recorded');
      setReportOpen(false);
      setIncidentText('');
      setIncidentSystems('');
      void loadThreats(threatRange);
      void load();
    } catch (e) {
      toast.error("Couldn't record the incident", errText(e, 'Try again.'));
    } finally {
      setReporting(false);
    }
  };

  const levelCount = (level: RiskLevel) => stats?.by_level?.[level] ?? 0;

  if (loading) {
    return (
      <div role="status" className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
        <span className="sr-only">Loading security events</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Security center</h1>
          <p className="text-muted-foreground">Sign-in and access events recorded for your organization.</p>
        </div>
        <Button variant="outline" className="min-h-[44px]" onClick={() => load(true)} disabled={refreshing}>
          <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {error ? (
        <Card>
          <CardContent className="space-y-3 py-8 text-center">
            <p role="alert" className="text-sm text-destructive">{error}</p>
            <p className="text-sm text-muted-foreground">Only organization administrators can view security events.</p>
            <Button variant="outline" className="min-h-[44px]" onClick={() => load(true)}>Try again</Button>
          </CardContent>
        </Card>
      ) : (
        <Tabs value={tab} onValueChange={setTab} className="space-y-6">
          <TabsList className="h-auto flex-wrap">
            <TabsTrigger value="overview" className="min-h-[44px]">Overview</TabsTrigger>
            <TabsTrigger value="devices" className="min-h-[44px]">Devices</TabsTrigger>
            <TabsTrigger value="compliance" className="min-h-[44px]">Compliance</TabsTrigger>
            <TabsTrigger value="policies" className="min-h-[44px]">Policies</TabsTrigger>
            <TabsTrigger value="threats" className="min-h-[44px]">Threats</TabsTrigger>
            <TabsTrigger value="events" className="min-h-[44px]">Events</TabsTrigger>
            <TabsTrigger value="scan" className="min-h-[44px]">Security scan</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="space-y-6">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
            <Card className="col-span-2 md:col-span-1">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">Events in 24 hours</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-3xl font-semibold">{stats?.total_events_24h ?? 0}</div>
              </CardContent>
            </Card>
            {(['critical', 'high', 'medium', 'low'] as RiskLevel[]).map((level) => (
              <Card key={level}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-medium">{labelize(level)} risk</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-3xl font-semibold">{levelCount(level)}</div>
                  <p className="text-xs text-muted-foreground">Last 24 hours</p>
                </CardContent>
              </Card>
            ))}
          </div>

          {dashboard && (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Security score</CardTitle></CardHeader>
                <CardContent>
                  <div className="text-3xl font-semibold">{dashboard.security_score} / 100</div>
                  <Progress value={dashboard.security_score} className="mt-3" aria-label="Security score" />
                  <p className="mt-2 text-xs text-muted-foreground">Starts at 100 and drops with critical and high-risk events of the last 24 hours.</p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Two-factor sign-in</CardTitle></CardHeader>
                <CardContent>
                  <div className="text-3xl font-semibold">
                    {dashboard.mfa_statistics.mfa_enabled_users}
                    {dashboard.mfa_statistics.total_users ? <span className="text-lg font-normal text-muted-foreground"> of {dashboard.mfa_statistics.total_users}</span> : null}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {dashboard.mfa_statistics.mfa_challenges_24h} challenges in 24 hours
                    {dashboard.mfa_statistics.mfa_success_rate !== null ? `, ${dashboard.mfa_statistics.mfa_success_rate}% passed` : ''}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Registered devices</CardTitle></CardHeader>
                <CardContent>
                  <div className="text-3xl font-semibold">{dashboard.device_statistics.total_devices}</div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {dashboard.device_statistics.trusted_devices} trusted, {dashboard.device_statistics.new_devices_24h} new in 24 hours
                  </p>
                </CardContent>
              </Card>
              {activity && (
                <Card>
                  <CardHeader className="pb-2"><CardTitle className="text-sm font-medium">Sign-ins, last 30 days</CardTitle></CardHeader>
                  <CardContent>
                    <div className="text-3xl font-semibold">{activity.login_statistics.total_logins}</div>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {activity.login_statistics.failed_logins} failed, {activity.login_statistics.unique_users} people
                    </p>
                  </CardContent>
                </Card>
              )}
            </div>
          )}

          {dashboard && (dashboard.threat_summary.active_threats.length > 0 || dashboard.threat_summary.recommendations.length > 0) && (
            <Card>
              <CardHeader>
                <CardTitle>Needs attention</CardTitle>
                <CardDescription>Open incidents and suggestions based on your own records.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {dashboard.threat_summary.active_threats.length > 0 && (
                  <ul className="space-y-2">
                    {dashboard.threat_summary.active_threats.map((t, i) => (
                      <li key={`${t.type}-${i}`} className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                          <div>
                            <p className="font-medium">{labelize(t.type)}</p>
                            <p className="text-muted-foreground">{t.description}</p>
                          </div>
                        </div>
                        <Badge variant="outline" className={RISK_STYLES[t.severity] || 'bg-muted text-muted-foreground'}>{labelize(t.severity)}</Badge>
                      </li>
                    ))}
                  </ul>
                )}
                {dashboard.threat_summary.recommendations.length > 0 && (
                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                    {dashboard.threat_summary.recommendations.map((r) => <li key={r}>{r}</li>)}
                  </ul>
                )}
              </CardContent>
            </Card>
          )}

          {activity && activity.event_breakdown.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>What was recorded</CardTitle>
                <CardDescription>Security events of the last 30 days by type.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Event</TableHead>
                        <TableHead>Risk</TableHead>
                        <TableHead className="text-right">Count</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {[...activity.event_breakdown].sort((a, b) => Number(b.count) - Number(a.count)).map((row) => (
                        <TableRow key={`${row.event_type}-${row.risk_level}`}>
                          <TableCell className="font-medium">{labelize(row.event_type)}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className={RISK_STYLES[row.risk_level] || 'bg-muted text-muted-foreground'}>{labelize(row.risk_level)}</Badge>
                          </TableCell>
                          <TableCell className="text-right">{row.count}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          )}
          </TabsContent>

          <TabsContent value="devices" className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Laptop className="h-4 w-4" aria-hidden="true" />Devices</CardTitle>
                <CardDescription>Browsers people signed in from. Trust the ones you know; sign-ins from new devices are treated as higher risk.</CardDescription>
              </CardHeader>
              <CardContent>
                {devicesError ? (
                  <div className="space-y-2 py-4 text-center">
                    <p role="alert" className="text-sm text-destructive">{devicesError}</p>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void loadDevices()}>Try again</Button>
                  </div>
                ) : devices === null ? (
                  <Skeleton className="h-32 w-full" />
                ) : devices.length === 0 ? (
                  <div className="py-8 text-center text-muted-foreground">
                    <Laptop className="mx-auto mb-3 h-10 w-10" aria-hidden="true" />
                    <p className="font-medium text-foreground">No devices yet</p>
                    <p className="mt-1 text-sm">A device is listed here the first time its user opens the app.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Device</TableHead>
                          <TableHead>Person</TableHead>
                          <TableHead>Last IP address</TableHead>
                          <TableHead>Last seen</TableHead>
                          <TableHead>Status</TableHead>
                          <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {devices.map((d) => (
                          <TableRow key={d.id}>
                            <TableCell>
                              <p className="font-medium">{describeBrowser(d.device_info?.userAgent)}</p>
                              <p className="text-xs text-muted-foreground">{[d.device_info?.screen, d.device_info?.timezone].filter(Boolean).join(' · ')}</p>
                            </TableCell>
                            <TableCell>
                              <p>{d.user_name || '—'}</p>
                              <p className="text-xs text-muted-foreground">{d.user_email}</p>
                            </TableCell>
                            <TableCell className="font-mono text-sm">{d.ip_address || '—'}{d.geo_location?.country ? ` (${d.geo_location.country})` : ''}</TableCell>
                            <TableCell className="whitespace-nowrap text-sm">{d.last_seen ? new Date(d.last_seen).toLocaleString() : '—'}</TableCell>
                            <TableCell>
                              <Badge variant="outline" className={d.trust_level === 'trusted' ? RISK_STYLES.low : 'bg-muted text-muted-foreground'}>
                                {d.trust_level === 'trusted' ? 'Trusted' : 'Not yet trusted'}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex justify-end gap-2">
                                <Button variant="outline" className="min-h-[44px]" disabled={deviceBusy === d.id} onClick={() => void setTrust(d, d.trust_level === 'trusted' ? 'new' : 'trusted')}>
                                  {d.trust_level === 'trusted' ? 'Stop trusting' : 'Trust'}
                                </Button>
                                <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={`Remove ${describeBrowser(d.device_info?.userAgent)} of ${d.user_name || 'this person'}`} disabled={deviceBusy === d.id} onClick={() => setRemoving(d)}>
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="compliance" className="space-y-6">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle>Compliance report</CardTitle>
                    <CardDescription>The last 30 days, judged from your own sign-in, two-factor and incident records. It supports an audit but is not a certification.</CardDescription>
                  </div>
                  <Select value={framework} onValueChange={setFramework}>
                    <SelectTrigger aria-label="Framework" className="min-h-[44px] w-44"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general">General</SelectItem>
                      <SelectItem value="soc2">SOC 2</SelectItem>
                      <SelectItem value="gdpr">GDPR</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </CardHeader>
              <CardContent className="space-y-6">
                {complianceError ? (
                  <div className="space-y-2 py-4 text-center">
                    <p role="alert" className="text-sm text-destructive">{complianceError}</p>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void loadCompliance(framework)}>Try again</Button>
                  </div>
                ) : complianceLoading && !compliance ? (
                  <Skeleton className="h-40 w-full" />
                ) : compliance ? (
                  <>
                    <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-5">
                      <div><dt className="text-muted-foreground">Events recorded</dt><dd className="text-2xl font-semibold">{compliance.summary.total_events}</dd></div>
                      <div><dt className="text-muted-foreground">Critical</dt><dd className="text-2xl font-semibold">{compliance.summary.critical_events}</dd></div>
                      <div><dt className="text-muted-foreground">High risk</dt><dd className="text-2xl font-semibold">{compliance.summary.high_risk_events}</dd></div>
                      <div><dt className="text-muted-foreground">Sign-ins</dt><dd className="text-2xl font-semibold">{compliance.login_statistics.total_logins}</dd></div>
                      <div><dt className="text-muted-foreground">Failed sign-ins</dt><dd className="text-2xl font-semibold">{compliance.login_statistics.failed_logins}</dd></div>
                    </dl>
                    <ul className="divide-y rounded-lg border">
                      {compliance.compliance_controls.map((c, i) => (
                        <li key={`${c.control}-${i}`} className="flex items-start justify-between gap-3 p-4 text-sm">
                          <div>
                            <p className="font-medium">{c.control} · {c.description}</p>
                            <p className="text-muted-foreground">{c.evidence}</p>
                          </div>
                          {c.status === 'met' ? (
                            <Badge variant="outline" className={RISK_STYLES.low}>Looks good</Badge>
                          ) : (
                            <Badge variant="outline" className={RISK_STYLES.medium}>Needs attention</Badge>
                          )}
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                      {new Date(compliance.period.start).toLocaleDateString()} to {new Date(compliance.period.end).toLocaleDateString()}
                    </p>
                  </>
                ) : null}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="policies" className="space-y-6">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle>Security policies</CardTitle>
                    <CardDescription>These rules are checked every time someone signs in or refreshes a session.</CardDescription>
                  </div>
                  <Button asChild variant="outline" className="min-h-[44px]">
                    <Link to="/settings/security">Change in security settings</Link>
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {policyError ? (
                  <div className="space-y-2 py-4 text-center">
                    <p role="alert" className="text-sm text-destructive">{policyError}</p>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void loadPolicy()}>Try again</Button>
                  </div>
                ) : !policy ? (
                  <Skeleton className="h-40 w-full" />
                ) : (
                  <ul className="divide-y rounded-lg border">
                    {[
                      ['Two-factor sign-in', policy.two_factor_required ? 'Required for everyone' : 'Optional', policy.two_factor_required],
                      ['Allowed IP addresses', policy.ip_whitelist.length > 0 ? `${policy.ip_whitelist.length} allowed: ${policy.ip_whitelist.join(', ')}` : 'Any address', policy.ip_whitelist.length > 0],
                      ['Sign out after inactivity', `${policy.session_timeout_minutes} minutes`, true],
                      ['Longest session', policy.max_session_age_hours > 0 ? `${policy.max_session_age_hours} hours` : 'No limit', policy.max_session_age_hours > 0],
                      ['Password length', `At least ${policy.password_policy.min_length} characters`, true],
                      ['Password content', [policy.password_policy.require_uppercase && 'capital letter', policy.password_policy.require_lowercase && 'lowercase letter', policy.password_policy.require_numbers && 'number', policy.password_policy.require_symbols && 'symbol'].filter(Boolean).join(', ') || 'No extra rules', true],
                      ['Password reuse', policy.password_policy.history_count > 0 ? `Last ${policy.password_policy.history_count} passwords can't be reused` : 'Allowed', policy.password_policy.history_count > 0],
                      ['Audit log retention', `${policy.audit_log_retention_days} days`, true],
                    ].map(([name, value, on]) => (
                      <li key={String(name)} className="flex items-center justify-between gap-3 p-4 text-sm">
                        <span className="font-medium">{name}</span>
                        <span className="flex items-center gap-2 text-right text-muted-foreground">
                          {on ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" /> : null}
                          {value}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {policy?.is_default && <p className="mt-3 text-xs text-muted-foreground">These are the defaults. Nobody has saved a custom policy yet.</p>}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="events" className="space-y-6">
            <SecurityEventsList onSelect={(event) => setSelected(event as SecurityEventRow)} refreshKey={eventsRefreshKey} />
          </TabsContent>

          <TabsContent value="threats" className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>High-risk activity</CardTitle>
                <CardDescription>The latest critical and high-risk security events, and open incidents.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {(() => {
                  const risky = events.filter((e) => e.risk_level === 'critical' || e.risk_level === 'high').slice(0, 6);
                  const open = dashboard?.threat_summary.active_threats ?? [];
                  if (risky.length === 0 && open.length === 0) {
                    return (
                      <div className="py-4 text-center text-muted-foreground">
                        <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <p>No high-risk activity or open incidents.</p>
                      </div>
                    );
                  }
                  return (
                    <ul className="space-y-2">
                      {open.map((t, i) => (
                        <li key={`open-${i}`} className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
                          <div><p className="font-medium">Open incident: {labelize(t.type)}</p><p className="text-muted-foreground">{t.description}</p></div>
                          <Badge variant="outline" className={RISK_STYLES[t.severity] || ''}>{labelize(t.severity)}</Badge>
                        </li>
                      ))}
                      {risky.map((e) => (
                        <li key={e.id} className="flex items-start justify-between gap-3 rounded-lg border p-3 text-sm">
                          <div>
                            <p className="font-medium">{labelize(e.event_type)}</p>
                            <p className="text-muted-foreground">{new Date(e.created_at).toLocaleString()} · {e.ip_address || 'unknown address'}</p>
                          </div>
                          <Badge variant="outline" className={RISK_STYLES[String(e.risk_level)] || ''}>{labelize(String(e.risk_level))}</Badge>
                        </li>
                      ))}
                    </ul>
                  );
                })()}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle>Threats and incidents</CardTitle>
                    <CardDescription>Security incidents your team logged, grouped by type, and the addresses they came from.</CardDescription>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Select value={threatRange} onValueChange={setThreatRange}>
                      <SelectTrigger aria-label="Time range" className="min-h-[44px] w-40"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="24h">Last 24 hours</SelectItem>
                        <SelectItem value="7d">Last 7 days</SelectItem>
                        <SelectItem value="30d">Last 30 days</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button className="min-h-[44px]" onClick={() => setReportOpen(true)}>
                      <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                      Report an incident
                    </Button>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-6">
                {threatsError ? (
                  <div className="space-y-2 py-4 text-center">
                    <p role="alert" className="text-sm text-destructive">{threatsError}</p>
                    <Button variant="outline" className="min-h-[44px]" onClick={() => void loadThreats(threatRange)}>Try again</Button>
                  </div>
                ) : threatsLoading && !threats ? (
                  <Skeleton className="h-32 w-full" />
                ) : !threats || threats.threats.length === 0 ? (
                  <div className="py-8 text-center text-muted-foreground">
                    <CheckCircle2 className="mx-auto mb-3 h-10 w-10 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                    <p className="font-medium text-foreground">No incidents in this period</p>
                    <p className="mt-1 text-sm">Use Report an incident to log one.</p>
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Type</TableHead>
                            <TableHead>Severity</TableHead>
                            <TableHead className="text-right">Incidents</TableHead>
                            <TableHead>Last seen</TableHead>
                            <TableHead>From</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {threats.threats.map((t) => (
                            <TableRow key={`${t.threat_type}-${t.severity}`}>
                              <TableCell className="font-medium">{labelize(t.threat_type)}</TableCell>
                              <TableCell><Badge variant="outline" className={RISK_STYLES[t.severity] || 'bg-muted text-muted-foreground'}>{labelize(t.severity)}</Badge></TableCell>
                              <TableCell className="text-right">{t.occurrences}</TableCell>
                              <TableCell className="whitespace-nowrap text-sm">{new Date(t.last_occurrence).toLocaleString()}</TableCell>
                              <TableCell className="font-mono text-sm">{(t.source_ips ?? []).join(', ') || '—'}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                    {threats.attackingSources.length > 0 && (
                      <div>
                        <h3 className="mb-2 text-sm font-medium">Most frequent sources</h3>
                        <ul className="space-y-1 text-sm">
                          {threats.attackingSources.map((src) => (
                            <li key={src.source_ip} className="flex justify-between gap-3">
                              <span className="font-mono">{src.source_ip}</span>
                              <span className="text-muted-foreground">{src.attack_count} {Number(src.attack_count) === 1 ? 'incident' : 'incidents'}: {src.threat_types.map(labelize).join(', ')}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><Globe className="h-4 w-4" aria-hidden="true" />Check an IP address</CardTitle>
                <CardDescription>Looks the address up against the gateway's block rules and its country list. Leave it empty to check your own.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void checkIp(); }}>
                  <div className="space-y-2">
                    <Label htmlFor="ip-check">IP address</Label>
                    <Input id="ip-check" value={ipInput} onChange={(e) => setIpInput(e.target.value)} placeholder="For example 203.0.113.7" className="min-h-[44px] w-64" />
                  </div>
                  <Button type="submit" className="min-h-[44px]" disabled={ipChecking}>
                    {ipChecking && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                    Check
                  </Button>
                </form>
                {ipError && <p role="alert" className="text-sm text-destructive">{ipError}</p>}
                {ipResult && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-mono">{ipResult.ip}</span>
                    <Badge variant="outline" className={RISK_STYLES[ipResult.reputation.risk_level] || 'bg-muted text-muted-foreground'}>{labelize(ipResult.reputation.risk_level)} risk</Badge>
                    {ipResult.reputation.geo?.country && <span className="text-muted-foreground">{ipResult.reputation.geo.country}</span>}
                    {ipResult.reputation.reasons.length > 0
                      ? <span className="text-muted-foreground">{ipResult.reputation.reasons.join('; ')}</span>
                      : <span className="text-muted-foreground">No warnings.</span>}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="scan" className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><ScanSearch className="h-4 w-4" aria-hidden="true" />Security scan</CardTitle>
                <CardDescription>Checks your recent activity and accounts for signs of attack. A full scan also checks how passwords are stored.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="scan-type">Scan</Label>
                    <Select value={scanType} onValueChange={(v) => setScanType(v as 'quick' | 'full')}>
                      <SelectTrigger id="scan-type" className="min-h-[44px] w-40"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="quick">Quick</SelectItem>
                        <SelectItem value="full">Full</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button className="min-h-[44px]" onClick={runScan} disabled={scanning}>
                    {scanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <ScanSearch className="mr-2 h-4 w-4" aria-hidden="true" />}
                    Run scan
                  </Button>
                </div>
                {scanError && <p role="alert" className="text-sm text-destructive">{scanError}</p>}
                {scan && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <Badge variant="outline" className={RISK_STYLES[scan.summary.overallRisk] || 'bg-muted text-muted-foreground'}>Overall risk: {scan.summary.overallRisk}</Badge>
                      <span className="text-sm text-muted-foreground">
                        {scan.summary.criticalIssues} critical, {scan.summary.highIssues} high, {scan.summary.mediumIssues} medium, {scan.summary.lowIssues} low · {new Date(scan.timestamp).toLocaleString()}
                      </span>
                    </div>
                    <ul className="divide-y rounded-lg border">
                      {Object.entries(scan.vulnerabilities).map(([key, v]) => (
                        <li key={key} className="flex items-center justify-between gap-3 p-3 text-sm">
                          <div>
                            <p className="font-medium">{SCAN_CHECKS[key]?.label ?? labelize(key)}</p>
                            <p className="text-muted-foreground">{SCAN_CHECKS[key]?.hint}</p>
                          </div>
                          {v.detected ? (
                            <Badge variant="outline" className={RISK_STYLES[v.severity] || ''}>{v.count} found</Badge>
                          ) : (
                            <span className="flex items-center gap-1 text-muted-foreground"><CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />Clear</span>
                          )}
                        </li>
                      ))}
                    </ul>
                    {scan.recommendations.length > 0 && (
                      <ul className="space-y-2">
                        {scan.recommendations.map((r) => (
                          <li key={r.message} className="rounded-lg border bg-muted/50 p-3 text-sm">
                            <p className="font-medium">{r.message}</p>
                            <p className="text-muted-foreground">{r.action}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}

      <AlertDialog open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this device?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing ? `${describeBrowser(removing.device_info?.userAgent)} of ${removing.user_name || 'this person'} is forgotten. It is listed again, as a new device, the next time they sign in.` : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
            <AlertDialogAction className="min-h-[44px]" onClick={() => void removeDevice()}>Remove device</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={reportOpen} onOpenChange={setReportOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Report an incident</DialogTitle>
            <DialogDescription>It is added to your organization's incident record.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="incident-type">What happened</Label>
                <Select value={incidentType} onValueChange={setIncidentType}>
                  <SelectTrigger id="incident-type" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>{INCIDENT_TYPES.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="incident-severity">Severity</Label>
                <Select value={incidentSeverity} onValueChange={setIncidentSeverity}>
                  <SelectTrigger id="incident-severity" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                    <SelectItem value="critical">Critical</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="incident-description">Description</Label>
              <Textarea id="incident-description" value={incidentText} onChange={(e) => setIncidentText(e.target.value)} rows={4} placeholder="What did you see, and when?" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="incident-systems">Affected systems (optional)</Label>
              <Input id="incident-systems" value={incidentSystems} onChange={(e) => setIncidentSystems(e.target.value)} placeholder="Separate with commas" className="min-h-[44px]" />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" className="min-h-[44px]" onClick={() => setReportOpen(false)}>Cancel</Button>
              <Button className="min-h-[44px]" onClick={reportIncident} disabled={reporting || !incidentText.trim()}>
                {reporting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Record incident
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!selected} onOpenChange={(open) => { if (!open) setSelected(null); }}>
        <DialogContent className="max-h-[80vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{selected && labelize(selected.event_type)}</DialogTitle>
            <DialogDescription>{selected && new Date(selected.created_at).toLocaleString()}</DialogDescription>
          </DialogHeader>
          {selected && (
            <dl className="space-y-3 text-sm">
              <div><dt className="text-muted-foreground">User ID</dt><dd className="break-all font-mono">{selected.user_id || '—'}</dd></div>
              <div><dt className="text-muted-foreground">IP address</dt><dd className="font-mono">{selected.ip_address || '—'}</dd></div>
              <div>
                <dt className="mb-1 text-muted-foreground">Details</dt>
                <dd>
                  <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
                    {JSON.stringify(selected.details ?? {}, null, 2)}
                  </pre>
                </dd>
              </div>
            </dl>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
