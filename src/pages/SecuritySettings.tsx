import React, { useEffect } from 'react';
import EnterpriseSecurity from '@/components/enterprise/EnterpriseSecurity';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { HelpLink } from '@/components/help/HelpLink';

/** Security policy of the current organization: two-factor, sessions, password rules, IP allowlist and single sign-on. */
const SecuritySettings: React.FC = () => {
  const { tenantId } = useEffectiveTenant();

  useEffect(() => {
    document.title = 'Security | FlowTicket';
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Security</h1>
        <p className="text-muted-foreground">Two-factor sign-in, sessions, password rules, allowed networks and single sign-on.</p>
        <HelpLink doc="guides/ROLES" className="-ml-1">Read the guide</HelpLink>
      </div>
      <EnterpriseSecurity tenantId={tenantId || undefined} />
    </div>
  );
};

export default SecuritySettings;
