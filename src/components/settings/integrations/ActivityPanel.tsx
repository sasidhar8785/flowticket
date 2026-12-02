import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { integrationsService, type ActivityEntry, type StatsRow } from '@/services/integrationsService';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Usage of the last 7 days and the most recent calls (no credentials or message bodies are ever logged). */
export const ActivityPanel = ({ integrationId, connected }: { integrationId: string; connected: boolean }) => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<{ total: number; failed: number }>({ total: 0, failed: 0 });
  const [rows, setRows] = useState<ActivityEntry[]>([]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([integrationsService.stats(integrationId, 7), integrationsService.activity(integrationId, 8)])
      .then(([s, a]: [StatsRow[], ActivityEntry[]]) => {
        if (cancelled) return;
        setStats({ total: s.reduce((n, r) => n + Number(r.total_requests), 0), failed: s.reduce((n, r) => n + Number(r.failed_requests), 0) });
        setRows(a);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : 'Activity could not be loaded'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [integrationId, connected]);

  if (loading) return <Skeleton className="h-32 w-full" aria-busy="true" />;
  if (error) return <p className="text-sm text-destructive">{error}</p>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border p-4">
          <p className="text-2xl font-semibold tabular-nums">{stats.total}</p>
          <p className="text-sm text-muted-foreground">Calls in 7 days</p>
        </div>
        <div className="rounded-xl border p-4">
          <p className="text-2xl font-semibold tabular-nums">{stats.failed}</p>
          <p className="text-sm text-muted-foreground">Failed</p>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No activity yet.</p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {rows.map((r, i) => (
            <li key={`${r.created_at}-${i}`} className="flex items-start gap-3 p-3 text-sm">
              {r.status === 'success' ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Succeeded" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-label="Failed" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{r.operation_type}</p>
                {r.error_message && <p className="break-words text-destructive">{r.error_message}</p>}
              </div>
              <time className="shrink-0 text-xs text-muted-foreground" dateTime={r.created_at}>{when(r.created_at)}</time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
