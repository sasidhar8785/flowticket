import React from 'react';
import { Info } from 'lucide-react';
import { usePlatformStatus } from '@/components/layout/MaintenanceGate';

/** Shown wherever plans are displayed: self-hosted installs include every feature and do not enforce plan limits. */
export const PlanEnforcementNote: React.FC<{ enforced?: boolean }> = ({ enforced }) => {
  const status = usePlatformStatus();
  const on = enforced ?? status?.planEnforcement;
  if (on !== false) return null;
  return (
    <div role="note" className="flex items-start gap-3 rounded-xl border bg-muted/40 px-4 py-3 text-sm">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <p>
        <span className="font-medium">Self-hosted: all features included.</span>{' '}
        <span className="text-muted-foreground">Plan limits are not enforced on this installation. Plans below describe the hosted tiers and can still be assigned to organizations.</span>
      </p>
    </div>
  );
};
