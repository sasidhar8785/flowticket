import React from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/contexts/AuthContext';
import { tenantService } from '@/services/TenantService';

/**
 * Opens the first-run setup wizard for an administrator whose organization has not finished or skipped it.
 * New organizations are created with settings.setup = 'pending' (auth-service sign-up); older ones have no value and are
 * never sent. Checked once per tab session and tenant, so leaving the wizard through the menu is not undone, and a
 * failed check never blocks the app.
 */
export function SetupGate({ children }: { children: React.ReactNode }) {
  const { user, tenantId } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isAdmin = user?.role === 'tenant_admin' || user?.role === 'global_admin';
  const initialPath = React.useRef(pathname);

  React.useEffect(() => {
    if (!isAdmin || !tenantId) return;
    const key = `ft-setup-checked:${tenantId}`;
    try { if (sessionStorage.getItem(key)) return; } catch { /* storage unavailable: check anyway */ }
    let cancelled = false;
    tenantService.getTenantSettings(tenantId)
      .then((data) => {
        if (cancelled) return;
        try { sessionStorage.setItem(key, '1'); } catch { /* ignore */ }
        if (data?.settings?.setup === 'pending' && !initialPath.current.startsWith('/onboarding')) {
          navigate('/onboarding', { replace: true });
        }
      })
      .catch(() => { /* not being able to check must never block the app */ });
    return () => { cancelled = true; };
  }, [isAdmin, tenantId, navigate]);

  return <>{children}</>;
}
