import React from 'react';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { Building2 } from 'lucide-react';
import EnterpriseAuditLogs from '@/components/enterprise/EnterpriseAuditLogs';

export default function AuditLogsPage() {
  const { tenantName, tenantId } = useEffectiveTenant();

  return (
    <div className="space-y-6">
      <div>
        {tenantName && (
          <div className="mb-1 flex items-center gap-2">
            <Building2 className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
            <span className="text-sm text-muted-foreground">{tenantName}</span>
          </div>
        )}
        <h1 className="text-3xl font-semibold tracking-tight">Audit logs</h1>
        <p className="text-muted-foreground">Review who did what and when across your organization.</p>
      </div>

      <EnterpriseAuditLogs tenantId={tenantId || undefined} showHeading={false} />
    </div>
  );
}
