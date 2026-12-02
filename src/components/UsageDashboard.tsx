import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertCircle, HardDrive, RefreshCw, Ticket, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { planService, type UsageLimits, type UsageMeter } from '@/services/planService';

const METERS: Array<{ key: keyof UsageLimits['usage']; label: string; hint: string; icon: React.ComponentType<{ className?: string }> }> = [
  { key: 'users', label: 'Team members', hint: 'People in your organization', icon: Users },
  { key: 'tickets', label: 'Tickets', hint: 'Created this month', icon: Ticket },
  { key: 'storage', label: 'Storage', hint: 'Attachments and files', icon: HardDrive },
  { key: 'api_calls', label: 'API activity', hint: 'Recorded this month', icon: Activity },
];

const fmt = (n: number) => new Intl.NumberFormat().format(n);

function MeterCard({ label, hint, icon: Icon, meter }: { label: string; hint: string; icon: React.ComponentType<{ className?: string }>; meter: UsageMeter }) {
  const near = !meter.unlimited && meter.percentage >= 90;
  const warm = !meter.unlimited && meter.percentage >= 75 && !near;
  const unit = meter.unit ? ` ${meter.unit}` : '';
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-medium">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
          {label}
        </CardTitle>
        <CardDescription>{hint}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-2xl font-semibold tabular-nums">
          {fmt(meter.current)}{unit}
          <span className="ml-1 text-sm font-normal text-muted-foreground">
            {meter.unlimited ? 'of unlimited' : `of ${fmt(meter.limit)}${unit}`}
          </span>
        </p>
        {meter.unlimited ? (
          <p className="text-xs text-muted-foreground">No limit on your plan</p>
        ) : (
          <>
            <Progress
              value={Math.min(100, meter.percentage)}
              aria-label={`${label}: ${meter.percentage}% of the plan limit used`}
              className={near ? '[&>div]:bg-destructive' : warm ? '[&>div]:bg-amber-500' : undefined}
            />
            <p className={`text-xs ${near ? 'text-destructive' : 'text-muted-foreground'}`}>
              {meter.percentage}% used{meter.remaining !== null ? ` · ${fmt(meter.remaining)}${unit} left` : ''}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Usage against the current plan's limits (GET /api/tenant/usage-limits). */
export function UsageDashboard() {
  const [data, setData] = useState<UsageLimits | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');

  const load = useCallback(async () => {
    setState('loading');
    try {
      setData(await planService.getUsageLimits());
      setState('ready');
    } catch {
      setState('error');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (state === 'loading') {
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" role="status" aria-live="polite" aria-label="Loading usage">
        {METERS.map((m) => <Skeleton key={m.key} className="h-36 w-full" />)}
      </div>
    );
  }

  if (state === 'error' || !data) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center">
        <AlertCircle className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm text-muted-foreground">Usage could not be loaded.</p>
        <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>
          <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {METERS.map((m) => <MeterCard key={m.key} label={m.label} hint={m.hint} icon={m.icon} meter={data.usage[m.key]} />)}
      </div>
      <p className="text-xs text-muted-foreground">
        Monthly counts reset on {new Date(data.reset_date).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}.
      </p>
    </div>
  );
}

export default UsageDashboard;
