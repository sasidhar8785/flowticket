import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { CheckCircle2, Circle, Rocket, Settings } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useCustomFieldsStatus } from './useCustomFieldsStatus';

const Row = ({ ok, children }) => (
  <li className={`flex min-h-[28px] items-center gap-2 text-sm ${ok ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}`}>
    {ok ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : <Circle className="h-4 w-4" aria-hidden="true" />}
    {children}
  </li>
);

/** Turns the enhanced (custom field aware) workflow system on and shows its capabilities and health. */
const EnhancedWorkflowControls = () => {
  const { toast } = useToast();
  const { status, loading, error, reload } = useCustomFieldsStatus();
  const [enabling, setEnabling] = useState(false);

  const enable = async () => {
    setEnabling(true);
    try {
      await apiClient.request('/api/custom-fields-workflows/enable-enhanced', { method: 'POST', body: JSON.stringify({}) });
      await reload();
      toast({ title: 'Enhanced workflows are on', description: 'Custom field conditions are available in your workflows.' });
    } catch (e) {
      toast({ title: 'Could not enable the enhanced system', description: e instanceof Error ? e.message : 'Try again.', variant: 'destructive' });
    } finally {
      setEnabling(false);
    }
  };

  if (loading) return <Skeleton className="h-48 w-full" />;
  if (error) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load the status</AlertTitle>
        <AlertDescription>{error}<Button variant="outline" className="mt-3 block min-h-[44px]" onClick={reload}>Try again</Button></AlertDescription>
      </Alert>
    );
  }

  const enabled = Boolean(status?.enhancedSystemEnabled);
  const cap = status?.capabilities || {};
  const health = status?.health || {};

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Settings className="h-5 w-5" aria-hidden="true" />Enhanced workflow system
            <Badge variant={enabled ? 'default' : 'secondary'}>{String(status?.currentSystem || 'original').toUpperCase()}</Badge>
          </CardTitle>
          <div className="flex min-h-[44px] items-center gap-2">
            <Switch id="enhanced-switch" checked={enabled} disabled={enabling || enabled} onCheckedChange={enable} aria-label="Enable the enhanced workflow system" />
            <label htmlFor="enhanced-switch" className="text-sm">{enabled ? 'Enhanced' : 'Original'}</label>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {!enabled ? (
          <Alert>
            <Rocket className="h-4 w-4" />
            <AlertTitle>Custom field workflows are available</AlertTitle>
            <AlertDescription>
              Turn on custom field conditions, type-aware comparisons and a fuller audit trail.
              <Button className="mt-3 block min-h-[44px]" onClick={enable} disabled={enabling}>{enabling ? 'Enabling' : 'Enable now'}</Button>
            </AlertDescription>
          </Alert>
        ) : (
          <Alert>
            <CheckCircle2 className="h-4 w-4" />
            <AlertTitle>Enhanced system active</AlertTitle>
            <AlertDescription>Your workflows support custom fields with type-aware evaluation.</AlertDescription>
          </Alert>
        )}
        <div className="grid gap-6 sm:grid-cols-2">
          <div>
            <h4 className="mb-2 text-sm font-semibold">Capabilities</h4>
            <ul>
              <Row ok={cap.customFields}>Custom field support</Row>
              <Row ok={cap.typeAwareEvaluation}>Type-aware evaluation</Row>
              <Row ok={cap.enhancedAuditTrail}>Enhanced audit trail</Row>
              <Row ok={cap.fallbackSupport}>Fallback support</Row>
            </ul>
          </div>
          <div>
            <h4 className="mb-2 text-sm font-semibold">System health</h4>
            <ul>
              <Row ok={health.overall}>Overall: {health.overall ? 'healthy' : 'needs attention'}</Row>
              <Row ok={health.originalSystem?.healthy}>Original system</Row>
              <Row ok={health.enhancedSystem?.healthy}>Enhanced system</Row>
            </ul>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

export default EnhancedWorkflowControls;
