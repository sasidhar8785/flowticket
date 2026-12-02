import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { apiClient } from '@/lib/api-client';

interface TicketSla {
  tracked: boolean;
  policy?: { id: string; name: string };
  calendar?: 'business_hours' | 'calendar_hours';
  timezone?: string;
  paused?: boolean;
  first_response?: {
    due_at: string | null;
    responded_at: string | null;
    breached: boolean;
    remaining_minutes: number | null;
  };
  resolution?: {
    due_at: string | null;
    resolved_at: string | null;
    breached: boolean;
    remaining_minutes: number | null;
    overdue_minutes: number | null;
  };
}

const span = (minutes: number) => {
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h < 48) return m ? `${h} h ${m} min` : `${h} h`;
  return `${Math.round(h / 24)} days`;
};

const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Not set';

/** SLA due times and what is left, as computed by sla-service (business hours, holidays and pauses applied). */
export const TicketSlaStatus: React.FC<{ ticketId: string; status?: string }> = ({ ticketId, status }) => {
  const [sla, setSla] = useState<TicketSla | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.request(`/api/sla/tickets/${encodeURIComponent(ticketId)}`, { method: 'GET' });
      setSla(res as TicketSla);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [ticketId]);

  // Refetch when the ticket status changes: it can start or stop the clock.
  useEffect(() => { load(); }, [load, status]);

  if (failed || !sla || !sla.tracked) return null; // no policy covers this ticket: show nothing rather than a guess

  const fr = sla.first_response;
  const res = sla.resolution;
  const businessNote = sla.calendar === 'business_hours' ? `Business hours (${sla.timezone})` : 'Calendar hours';
  const resolved = !!res?.resolved_at;

  return (
    <Card className="border-border">
      <CardHeader className="bg-muted/50 border-b border-border">
        <CardTitle className="flex items-center justify-between gap-2 text-lg text-foreground">
          SLA
          {sla.paused && <Badge variant="secondary">Paused, waiting on requester</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-6 text-sm">
        <p className="text-muted-foreground">{sla.policy?.name} · {businessNote}</p>

        {fr && (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-muted-foreground">First response</span>
              {fr.responded_at ? (
                <Badge variant="outline" className={fr.breached ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'}>
                  {fr.breached ? 'Answered late' : 'Met'}
                </Badge>
              ) : fr.breached ? (
                <Badge variant="outline" className="border-destructive/30 bg-destructive/10 text-destructive">Overdue</Badge>
              ) : null}
            </div>
            <div>Due {when(fr.due_at)}</div>
            {fr.responded_at ? (
              <div className="text-muted-foreground">Answered {when(fr.responded_at)}</div>
            ) : !fr.breached && fr.remaining_minutes != null ? (
              <div className="text-muted-foreground">{span(fr.remaining_minutes)} left{sla.calendar === 'business_hours' ? ' of business time' : ''}</div>
            ) : null}
          </div>
        )}

        {res && (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-muted-foreground">Resolution</span>
              {resolved ? (
                <Badge variant="outline" className={res.breached ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'}>
                  {res.breached ? 'Resolved late' : 'Met'}
                </Badge>
              ) : res.breached ? (
                <Badge variant="outline" className="border-destructive/30 bg-destructive/10 text-destructive">Overdue</Badge>
              ) : null}
            </div>
            <div>Due {when(res.due_at)}{sla.paused && !resolved ? ' if work resumes now' : ''}</div>
            {resolved ? (
              <div className="text-muted-foreground">Resolved {when(res.resolved_at)}</div>
            ) : res.breached && res.overdue_minutes != null ? (
              <div className="text-destructive">Overdue by {span(res.overdue_minutes)}</div>
            ) : res.remaining_minutes != null ? (
              <div className="text-muted-foreground">{span(res.remaining_minutes)} left{sla.calendar === 'business_hours' ? ' of business time' : ''}</div>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default TicketSlaStatus;
