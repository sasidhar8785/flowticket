import React, { useCallback, useEffect, useState } from 'react';
import { Laptop, Loader2, LogOut, RefreshCw, Smartphone } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { apiClient } from '@/lib/api-client';
import { describeUserAgent } from '@/lib/user-agent';
import { formatDateTime, useDatePreferences } from '@/lib/datetime';
import { getErrorMessage } from '@/lib/form-errors';

interface SessionRow {
  id: string;
  current: boolean;
  startedAt: string;
  lastUsedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
}

const VISIBLE_SESSIONS = 6;

/** "Active sessions": the places this account is signed in (auth-service GET/DELETE /auth/sessions). */
export const ActiveSessions: React.FC = () => {
  useDatePreferences();
  const { confirm, confirmDialog } = useConfirm();
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [signingOutOthers, setSigningOutOthers] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const rows = await apiClient.request('/api/auth/sessions');
      setSessions(Array.isArray(rows) ? rows : []);
    } catch (e) {
      setError(getErrorMessage(e, 'Try again.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const signOutOne = async (row: SessionRow) => {
    const device = describeUserAgent(row.userAgent).label;
    const ok = await confirm({
      title: 'Sign out this session?',
      description: `${device} will be signed out and needs to sign in again.`,
      confirmLabel: 'Sign out',
      destructive: true,
    });
    if (!ok) return;
    setBusyId(row.id);
    try {
      await apiClient.request(`/api/auth/sessions/${row.id}`, { method: 'DELETE' });
      setSessions((current) => (current || []).filter((s) => s.id !== row.id));
      toast.success('Session signed out');
    } catch (e) {
      toast.error("Couldn't sign out that session", getErrorMessage(e, 'Try again.'));
    } finally {
      setBusyId(null);
    }
  };

  const signOutOthers = async () => {
    const count = (sessions || []).filter((s) => !s.current).length;
    const ok = await confirm({
      title: `Sign out ${count} other ${count === 1 ? 'session' : 'sessions'}?`,
      description: 'Every other browser and device will be signed out. This session stays signed in.',
      confirmLabel: 'Sign out others',
      destructive: true,
    });
    if (!ok) return;
    setSigningOutOthers(true);
    try {
      await apiClient.request('/api/auth/sessions', { method: 'DELETE' });
      toast.success('Other sessions signed out');
      await load();
    } catch (e) {
      toast.error("Couldn't sign out your other sessions", getErrorMessage(e, 'Try again.'));
    } finally {
      setSigningOutOthers(false);
    }
  };

  const others = (sessions || []).filter((s) => !s.current).length;

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Active sessions</CardTitle>
          <CardDescription>The browsers and devices where you are signed in.</CardDescription>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="icon" className="h-11 w-11" onClick={() => void load()} aria-label="Refresh sessions">
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            className="min-h-[44px]"
            disabled={others === 0 || signingOutOthers}
            onClick={() => void signOutOthers()}
          >
            {signingOutOthers ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <LogOut className="mr-2 h-4 w-4" aria-hidden="true" />}
            Sign out other sessions
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/40 p-4 text-sm text-destructive">
            <span>Couldn't load your sessions. {error}</span>
            <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>Try again</Button>
          </div>
        ) : sessions === null ? (
          <div className="space-y-3" role="status" aria-label="Loading sessions">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : sessions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No active sessions found.</p>
        ) : (
          <ul className="divide-y rounded-lg border" aria-label="Active sessions">
            {(showAll ? sessions : sessions.slice(0, VISIBLE_SESSIONS)).map((row) => {
              const device = describeUserAgent(row.userAgent);
              const Icon = device.mobile ? Smartphone : Laptop;
              return (
                <li key={row.id} className="flex flex-wrap items-center gap-3 p-4">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted">
                    <Icon className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{device.label}</span>
                      {row.current && <Badge variant="secondary">This device</Badge>}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {row.ipAddress ? `${row.ipAddress.replace(/^::ffff:/, '')} · ` : ''}
                      Last active {formatDateTime(row.lastUsedAt)} · Signed in {formatDateTime(row.startedAt)}
                    </p>
                  </div>
                  {!row.current && (
                    <Button
                      variant="ghost"
                      className="min-h-[44px] text-destructive hover:text-destructive"
                      disabled={busyId === row.id}
                      onClick={() => void signOutOne(row)}
                    >
                      {busyId === row.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                      Sign out
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {sessions && sessions.length > VISIBLE_SESSIONS && (
          <Button variant="ghost" className="mt-3 min-h-[44px]" onClick={() => setShowAll((v) => !v)}>
            {showAll ? 'Show fewer' : `Show all ${sessions.length} sessions`}
          </Button>
        )}
      </CardContent>
      {confirmDialog}
    </Card>
  );
};
