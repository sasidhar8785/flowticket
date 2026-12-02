import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Loader2, Play, RefreshCw, ShieldAlert, ShieldCheck, Siren } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/common/appToast';
import { apiClient } from '@/lib/api-client';
import { formatDateTime } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/form-errors';
import { FormField } from '@/components/ui-patterns/FormField';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { focusFirstInvalidSoon } from '@/lib/validation';

type Severity = 'critical' | 'high' | 'medium' | 'low';

interface Vulnerability { detected: boolean; count: number; severity: Severity; exportAttempts?: number }
interface ScanReport {
  scanId: string;
  scanType: string;
  timestamp: string;
  summary: { overallRisk: Severity; criticalIssues: number; highIssues: number; mediumIssues: number; lowIssues: number };
  vulnerabilities: Record<string, Vulnerability>;
  recommendations: Array<{ type: Severity; message: string; action: string }>;
}
interface Threats {
  timeRange: string;
  threats: Array<{ threat_type: string; severity: Severity; occurrences: string; last_occurrence: string; source_ips: string[] | null }>;
  attackingSources: Array<{ source_ip: string; attack_count: string; threat_types: string[] }>;
}
interface ComplianceReport {
  framework: string;
  compliance: Record<string, { status: 'compliant' | 'non-compliant' | 'manual'; recommendation?: string | null; evidence?: string | null; [key: string]: unknown }>;
  generatedAt: string;
}

const FINDING_LABELS: Record<string, { label: string; what: string }> = {
  sqlInjection: { label: 'SQL injection attempts', what: 'Injection patterns in audit entries of the last 24 hours' },
  xssAttacks: { label: 'Script injection in tickets', what: 'Tickets created in the last 24 hours that contain script or frame markup' },
  authenticationThreats: { label: 'Failed sign-ins', what: 'More than 10 failed sign-ins in the last hour' },
  privilegeEscalation: { label: 'Role changes', what: 'Role changes in the last 24 hours' },
  dataExfiltration: { label: 'Bulk data access', what: 'Unusually many bulk downloads or large queries in the last 24 hours' },
  weakPasswords: { label: 'Weak password storage', what: 'Accounts whose password is not stored with the current hashing (full scan only)' },
  staleSessions: { label: 'Stale sessions', what: 'Sessions active but unused for 30 days' },
};
const CHECK_LABELS: Record<string, string> = {
  accessControls: 'Access controls', dataEncryption: 'Data encryption', auditLogging: 'Audit logging', incidentResponse: 'Incident response',
  riskAssessment: 'Risk assessment', securityPolicies: 'Security policies', accessManagement: 'Access management', businessContinuity: 'Business continuity',
  dataProtection: 'Data protection', consentManagement: 'Consent management', rightToErasure: 'Right to erasure', breachNotification: 'Breach notification',
  auditTrails: 'Audit trails', businessAssociates: 'Business associates',
};
const FRAMEWORKS = [
  { value: 'SOC2', label: 'SOC 2' }, { value: 'ISO27001', label: 'ISO 27001' }, { value: 'GDPR', label: 'GDPR' }, { value: 'HIPAA', label: 'HIPAA' },
];
const message = (e: unknown) => (getErrorMessage(e, 'Try again.'));
const sentence = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const severityVariant = (s: Severity): 'destructive' | 'default' | 'secondary' | 'outline' => (s === 'critical' || s === 'high' ? 'destructive' : s === 'medium' ? 'default' : 'secondary');

function ErrorBox({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
      <span>{text}</span>
      <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>Try again</Button>
    </div>
  );
}

const SecurityHardening: React.FC = () => {
  useEffect(() => { document.title = 'Security hardening | FlowTicket'; }, []);

  // ---- scan ----
  const [scanType, setScanType] = useState('quick');
  const [report, setReport] = useState<ScanReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const runScan = async () => {
    setScanning(true);
    setScanError(null);
    try {
      setReport((await apiClient.request('/api/security/scan', { method: 'POST', body: JSON.stringify({ scan_type: scanType }) })) as ScanReport);
    } catch (e) {
      setScanError(message(e));
    } finally {
      setScanning(false);
    }
  };

  // ---- threats ----
  const [range, setRange] = useState('24h');
  const [threats, setThreats] = useState<Threats | null>(null);
  const [threatsError, setThreatsError] = useState<string | null>(null);
  const loadThreats = useCallback(async () => {
    setThreatsError(null);
    try {
      setThreats((await apiClient.request(`/api/security/threats?range=${range}`)) as Threats);
    } catch (e) {
      setThreatsError(message(e));
    }
  }, [range]);
  useEffect(() => { void loadThreats(); }, [loadThreats]);

  // ---- incident ----
  const [incidentOpen, setIncidentOpen] = useState(false);
  const [incident, setIncident] = useState({ incident_type: '', severity: 'medium', description: '' });
  const [reporting, setReporting] = useState(false);
  const [incidentProblems, setIncidentProblems] = useState<{ type?: string; description?: string }>({});
  const [incidentError, setIncidentError] = useState<string | null>(null);
  const incidentFormRef = React.useRef<HTMLFormElement>(null);
  const submitIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    setIncidentError(null);
    const found: typeof incidentProblems = {};
    if (!incident.incident_type.trim()) found.type = 'Say what happened, for example "Phishing email".';
    if (!incident.description.trim()) found.description = 'Add a few details so the team can follow up.';
    setIncidentProblems(found);
    if (Object.keys(found).length > 0) { focusFirstInvalidSoon(incidentFormRef.current); return; }
    setReporting(true);
    try {
      await apiClient.request('/api/security/incident', { method: 'POST', body: JSON.stringify({ ...incident, incident_type: incident.incident_type.trim(), description: incident.description.trim() }) });
      toast.success('Incident reported');
      setIncidentOpen(false);
      setIncident({ incident_type: '', severity: 'medium', description: '' });
      void loadThreats();
    } catch (err) {
      setIncidentError(getErrorMessage(err, 'We could not report the incident. What you entered is still here. Try again.'));
    } finally {
      setReporting(false);
    }
  };

  // ---- compliance ----
  const [framework, setFramework] = useState('SOC2');
  const [compliance, setCompliance] = useState<ComplianceReport | null>(null);
  const [complianceError, setComplianceError] = useState<string | null>(null);
  const loadCompliance = useCallback(async () => {
    setComplianceError(null);
    setCompliance(null);
    try {
      setCompliance((await apiClient.request(`/api/security/compliance/${framework}`)) as ComplianceReport);
    } catch (e) {
      setComplianceError(message(e));
    }
  }, [framework]);
  useEffect(() => { void loadCompliance(); }, [loadCompliance]);

  const counts = compliance ? Object.values(compliance.compliance).reduce((acc, c) => ({ ...acc, [c.status]: (acc[c.status] || 0) + 1 }), {} as Record<string, number>) : null;

  return (
    <div className="page-wide space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Security hardening</h1>
          <p className="mt-1 text-muted-foreground">Scan this organization for attack patterns, review threats and check compliance frameworks.</p>
        </div>
        <Button variant="outline" className="min-h-[44px]" onClick={() => setIncidentOpen(true)}>
          <Siren className="mr-2 h-4 w-4" aria-hidden="true" /> Report an incident
        </Button>
      </div>

      <Tabs defaultValue="scan" className="space-y-6">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="scan" className="min-h-[44px]">Security scan</TabsTrigger>
          <TabsTrigger value="threats" className="min-h-[44px]">Threats</TabsTrigger>
          <TabsTrigger value="compliance" className="min-h-[44px]">Compliance</TabsTrigger>
        </TabsList>

        {/* ---------------------------------------------------- scan ---------------------------------------------------- */}
        <TabsContent value="scan" className="mt-0 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Run a scan</CardTitle>
              <CardDescription>Looks through recent audit entries, tickets and sessions of your organization. A quick scan takes a second; a full scan also checks password storage.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-end gap-3">
              <div className="space-y-2">
                <Label htmlFor="scan-type">Scan type</Label>
                <Select value={scanType} onValueChange={setScanType}>
                  <SelectTrigger id="scan-type" className="min-h-[44px] w-48"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="quick">Quick</SelectItem>
                    <SelectItem value="full">Full</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button className="min-h-[44px]" disabled={scanning} onClick={() => void runScan()}>
                {scanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
                {scanning ? 'Scanning…' : 'Run scan'}
              </Button>
            </CardContent>
          </Card>

          {scanError && <ErrorBox text={`The scan failed. ${scanError}`} onRetry={() => void runScan()} />}

          {report && (
            <Card aria-live="polite">
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
                <div className="space-y-1.5">
                  <CardTitle className="flex items-center gap-2">
                    {report.summary.overallRisk === 'low' ? <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" /> : <ShieldAlert className="h-5 w-5 text-destructive" aria-hidden="true" />}
                    Overall risk: <span className="capitalize">{report.summary.overallRisk}</span>
                  </CardTitle>
                  <CardDescription>{sentence(report.scanType)} scan, {formatDateTime(report.timestamp)}</CardDescription>
                </div>
                <div className="flex flex-wrap gap-2 text-sm">
                  {(['critical', 'high', 'medium', 'low'] as Severity[]).map((s) => {
                    const n = report.summary[`${s}Issues` as 'criticalIssues'];
                    return <Badge key={s} variant={n > 0 ? severityVariant(s) : 'outline'} className="capitalize">{n} {s}</Badge>;
                  })}
                </div>
              </CardHeader>
              <CardContent className="space-y-6">
                <ul className="divide-y rounded-lg border" aria-label="Findings">
                  {Object.entries(report.vulnerabilities).map(([key, v]) => {
                    const meta = FINDING_LABELS[key] ?? { label: sentence(key), what: '' };
                    return (
                      <li key={key} className="flex flex-wrap items-center gap-3 p-3">
                        {v.detected ? <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" /> : <CheckCircle2 className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium">{meta.label}</p>
                          <p className="text-xs text-muted-foreground">{meta.what}</p>
                        </div>
                        <span className="text-sm tabular-nums">{v.count}</span>
                        <Badge variant={v.detected ? severityVariant(v.severity) : 'outline'}>{v.detected ? 'Needs attention' : 'Clear'}</Badge>
                      </li>
                    );
                  })}
                </ul>
                <section aria-label="Recommendations">
                  <h3 className="mb-2 text-base font-medium">Recommendations</h3>
                  {report.recommendations.length === 0 ? (
                    <p className="rounded-lg border p-4 text-sm text-muted-foreground">Nothing to act on. No attack patterns were found in the data that was scanned.</p>
                  ) : (
                    <ul className="space-y-2">
                      {report.recommendations.map((r, i) => (
                        <li key={i} className="rounded-lg border p-3 text-sm">
                          <Badge variant={severityVariant(r.type)} className="mr-2 capitalize">{r.type}</Badge>
                          <span className="font-medium">{r.message}.</span> <span className="text-muted-foreground">{r.action}.</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* -------------------------------------------------- threats --------------------------------------------------- */}
        <TabsContent value="threats" className="mt-0 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Label htmlFor="threat-range">Time range</Label>
              <Select value={range} onValueChange={setRange}>
                <SelectTrigger id="threat-range" className="min-h-[44px] w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="1h">Last hour</SelectItem>
                  <SelectItem value="24h">Last 24 hours</SelectItem>
                  <SelectItem value="7d">Last 7 days</SelectItem>
                  <SelectItem value="30d">Last 30 days</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => void loadThreats()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Refresh
            </Button>
          </div>

          {threatsError ? (
            <ErrorBox text={`Couldn't load threats. ${threatsError}`} onRetry={() => void loadThreats()} />
          ) : !threats ? (
            <Skeleton className="h-40" role="status" aria-label="Loading" />
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              <Card>
                <CardHeader><CardTitle>Threats</CardTitle><CardDescription>Security incidents grouped by type and severity.</CardDescription></CardHeader>
                <CardContent>
                  {threats.threats.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No incidents in this period.</p>
                  ) : (
                    <ul className="divide-y rounded-lg border">
                      {threats.threats.map((t, i) => (
                        <li key={`${t.threat_type}-${t.severity}-${i}`} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                          <Badge variant={severityVariant(t.severity)} className="capitalize">{t.severity}</Badge>
                          <span className="min-w-0 flex-1 font-medium">{sentence(t.threat_type)}</span>
                          <span className="tabular-nums text-muted-foreground">{t.occurrences} {Number(t.occurrences) === 1 ? 'time' : 'times'}</span>
                          <span className="w-full text-xs text-muted-foreground">Last seen {formatDateTime(t.last_occurrence)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Top sources</CardTitle><CardDescription>Addresses behind the most incidents.</CardDescription></CardHeader>
                <CardContent>
                  {threats.attackingSources.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No source addresses were recorded.</p>
                  ) : (
                    <ul className="divide-y rounded-lg border">
                      {threats.attackingSources.map((s) => (
                        <li key={s.source_ip} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                          <span className="font-mono">{s.source_ip}</span>
                          <span className="min-w-0 flex-1 text-muted-foreground">{s.threat_types.map(sentence).join(', ')}</span>
                          <span className="tabular-nums">{s.attack_count}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          )}
        </TabsContent>

        {/* ------------------------------------------------- compliance ------------------------------------------------- */}
        <TabsContent value="compliance" className="mt-0 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Label htmlFor="framework">Framework</Label>
              <Select value={framework} onValueChange={setFramework}>
                <SelectTrigger id="framework" className="min-h-[44px] w-44"><SelectValue /></SelectTrigger>
                <SelectContent>{FRAMEWORKS.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => void loadCompliance()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Refresh
            </Button>
          </div>

          {complianceError ? (
            <ErrorBox text={`Couldn't build the report. ${complianceError}`} onRetry={() => void loadCompliance()} />
          ) : !compliance ? (
            <Skeleton className="h-48" role="status" aria-label="Loading" />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><ClipboardCheck className="h-5 w-5" aria-hidden="true" /> {FRAMEWORKS.find((f) => f.value === compliance.framework)?.label ?? compliance.framework} report</CardTitle>
                <CardDescription>
                  {counts?.compliant ?? 0} met, {counts?.['non-compliant'] ?? 0} need attention, {counts?.manual ?? 0} to confirm by hand. Generated {formatDateTime(compliance.generatedAt)}.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="divide-y rounded-lg border" aria-label="Compliance checks">
                  {Object.entries(compliance.compliance).map(([key, check]) => (
                    <li key={key} className="space-y-1 p-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="min-w-0 flex-1 text-sm font-medium">{CHECK_LABELS[key] ?? sentence(key.replace(/([A-Z])/g, ' $1').toLowerCase())}</span>
                        <Badge variant={check.status === 'compliant' ? 'secondary' : check.status === 'non-compliant' ? 'destructive' : 'outline'}>
                          {check.status === 'compliant' ? 'Met' : check.status === 'non-compliant' ? 'Needs attention' : 'Confirm by hand'}
                        </Badge>
                      </div>
                      {check.evidence && <p className="text-xs text-muted-foreground">{check.evidence}</p>}
                      {check.recommendation && <p className="text-sm text-muted-foreground">{check.recommendation}</p>}
                    </li>
                  ))}
                </ul>
                <Alert className="mt-4">
                  <AlertTitle>What this report covers</AlertTitle>
                  <AlertDescription>Checks marked “Met” or “Needs attention” are measured from this system’s own settings and data. “Confirm by hand” items are processes the system cannot see.</AlertDescription>
                </Alert>
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>

      <Dialog open={incidentOpen} onOpenChange={setIncidentOpen}>
        <DialogContent className="sm:max-w-md">
          <form ref={incidentFormRef} onSubmit={submitIncident} noValidate className="space-y-4">
            <DialogHeader>
              <DialogTitle>Report a security incident</DialogTitle>
              <DialogDescription>It is recorded for your organization and appears under Threats.</DialogDescription>
            </DialogHeader>
            <FormField label="What happened" id="incident-type" required error={incidentProblems.type}>
              {(f) => <Input {...f} className="min-h-[44px]" value={incident.incident_type} onChange={(e) => { setIncident((i) => ({ ...i, incident_type: e.target.value })); setIncidentProblems((p) => ({ ...p, type: undefined })); }} placeholder="Phishing email, lost laptop…" maxLength={100} autoComplete="off" />}
            </FormField>
            <div className="space-y-2">
              <Label htmlFor="incident-severity">Severity</Label>
              <Select value={incident.severity} onValueChange={(v) => setIncident((i) => ({ ...i, severity: v }))}>
                <SelectTrigger id="incident-severity" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                <SelectContent>{['low', 'medium', 'high', 'critical'].map((s) => <SelectItem key={s} value={s} className="capitalize">{s}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <FormField label="Details" id="incident-description" required error={incidentProblems.description}>
              {(f) => <Textarea {...f} className="min-h-[96px]" maxLength={5000} value={incident.description} onChange={(e) => { setIncident((i) => ({ ...i, description: e.target.value })); setIncidentProblems((p) => ({ ...p, description: undefined })); }} />}
            </FormField>
            <FormAlert message={incidentError} />
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setIncidentOpen(false)}>Cancel</Button>
              <Button type="submit" className="min-h-[44px]" disabled={reporting}>
                {reporting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                Report incident
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default SecurityHardening;
