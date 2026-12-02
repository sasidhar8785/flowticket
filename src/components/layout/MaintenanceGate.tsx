import React from 'react';
import { Link } from 'react-router';
import { Construction, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import { isGlobalAdmin } from '@/lib/permissions';
import { platformService, type PlatformStatus } from '@/services/platformService';

const POLL_MS = 30_000;

/** Platform state (maintenance, plan enforcement) from the public gateway endpoint; refreshed every 30 s and on focus. */
export function usePlatformStatus(): PlatformStatus | null {
  const [status, setStatus] = React.useState<PlatformStatus | null>(null);
  React.useEffect(() => {
    let active = true;
    const load = () => {
      platformService.getStatus().then((s) => { if (active) setStatus(s); }).catch(() => { /* keep the last known state */ });
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    window.addEventListener('focus', load);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', load); };
  }, []);
  return status;
}

/**
 * While maintenance mode is on (Admin > Settings) the gateway answers 503 to everyone but platform administrators.
 * Administrators see a banner above the page; everybody else sees a friendly "we'll be right back" screen
 * instead of pages that could not load anyway.
 */
export const MaintenanceGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuth();
  const status = usePlatformStatus();
  const maintenance = status?.maintenance;
  if (!maintenance?.enabled) return <>{children}</>;

  const message = maintenance.message || 'FlowTicket is undergoing scheduled maintenance. Please try again in a few minutes.';
  if (isGlobalAdmin(user?.role)) {
    return (
      <>
        <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm">
          <Construction className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            <span className="font-medium">Maintenance mode is on.</span>{' '}
            <span className="text-muted-foreground">Only platform administrators can use FlowTicket right now.</span>
          </p>
          <Button asChild variant="outline" size="sm" className="min-h-[44px]">
            <Link to="/admin?tab=settings">Turn it off</Link>
          </Button>
        </div>
        {children}
      </>
    );
  }

  return (
    <div role="status" className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-4 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-muted"><Construction className="h-7 w-7 text-muted-foreground" aria-hidden="true" /></span>
      <h1 className="text-2xl font-semibold tracking-tight">We'll be right back</h1>
      <p className="text-muted-foreground">{message}</p>
      <Button variant="outline" className="min-h-[44px] gap-2" onClick={() => window.location.reload()}>
        <RefreshCw className="h-4 w-4" aria-hidden="true" />
        Try again
      </Button>
    </div>
  );
};
