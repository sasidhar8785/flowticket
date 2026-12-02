import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertCircle, Database, Loader2, SearchCheck } from 'lucide-react';
import { workflowService, type CustomFieldUsage, type FieldRemovalAnalysis } from '@/services/WorkflowService';
import { getErrorMessage } from '@/lib/form-errors';

const STATUS_LABEL: Record<string, string> = { active: 'Active', draft: 'Draft', inactive: 'Paused' };

/**
 * Which custom fields are referenced by which workflows, and what removing a field would affect.
 * Reads the workflow service's real definitions; nothing is changed from here.
 */
export const WorkflowFieldUsage: React.FC = () => {
  const [rows, setRows] = useState<CustomFieldUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [analysing, setAnalysing] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<FieldRemovalAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows((await workflowService.getCustomFieldUsage()).custom_fields_usage || []);
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load custom field usage.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const analyse = async (fieldName: string) => {
    setAnalysing(fieldName);
    setAnalysisError(null);
    try {
      setAnalysis(await workflowService.getFieldRemovalAnalysis(fieldName));
    } catch (err) {
      setAnalysis(null);
      setAnalysisError(getErrorMessage(err, 'Could not analyse this field.'));
    } finally {
      setAnalysing(null);
    }
  };

  if (loading) {
    return <div className="space-y-3" aria-busy="true" aria-label="Loading custom field usage">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20 rounded-xl" />)}</div>;
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Custom field usage could not be loaded</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {error}
          <Button variant="outline" size="sm" className="min-h-[44px]" onClick={load}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (rows.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <Database className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <h3 className="mb-1 text-lg font-medium">No custom fields yet</h3>
          <p className="text-muted-foreground">Custom fields you add in Settings show up here with the workflows that use them.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Check where a custom field is used before you rename or remove it, so no workflow condition quietly stops matching.
      </p>
      {analysisError && (
        <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertDescription>{analysisError}</AlertDescription></Alert>
      )}
      <div className="grid gap-3">
        {rows.map((field) => (
          <Card key={field.id}>
            <CardContent className="flex flex-wrap items-center justify-between gap-4 p-4">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{field.field_name}</span>
                  <Badge variant="outline">{field.field_type}</Badge>
                  {field.category && <Badge variant="secondary">{field.category}</Badge>}
                </div>
                <p className="text-sm text-muted-foreground">
                  {field.workflow_count === 0
                    ? 'Not used by any workflow'
                    : `Used by ${field.workflow_count} ${field.workflow_count === 1 ? 'workflow' : 'workflows'}: ${field.workflows.map((w) => w.name).join(', ')}`}
                </p>
              </div>
              <Button variant="outline" className="min-h-[44px]" disabled={analysing !== null} onClick={() => analyse(field.field_name)}>
                {analysing === field.field_name ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <SearchCheck className="mr-2 h-4 w-4" aria-hidden="true" />}
                Check impact
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>

      <Dialog open={Boolean(analysis)} onOpenChange={(open) => { if (!open) setAnalysis(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Impact of removing “{analysis?.field_name}”</DialogTitle>
            <DialogDescription>Nothing has been changed. This is what depends on the field today.</DialogDescription>
          </DialogHeader>
          {analysis && (
            <div className="space-y-4">
              <dl className="grid grid-cols-3 gap-3 text-center">
                <div className="rounded-lg bg-muted/50 p-3"><dt className="text-xs text-muted-foreground">Workflows</dt><dd className="text-2xl font-semibold">{analysis.affected_workflows}</dd></div>
                <div className="rounded-lg bg-muted/50 p-3"><dt className="text-xs text-muted-foreground">Tickets with a value</dt><dd className="text-2xl font-semibold">{analysis.tickets_with_data}</dd></div>
                <div className="rounded-lg bg-muted/50 p-3"><dt className="text-xs text-muted-foreground">Runs in 90 days</dt><dd className="text-2xl font-semibold">{analysis.historical_executions}</dd></div>
              </dl>
              {analysis.workflows.length > 0 ? (
                <ul className="divide-y rounded-lg border">
                  {analysis.workflows.map((w) => (
                    <li key={w.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                      <span className="font-medium">{w.name}</span>
                      <span className="text-muted-foreground">
                        {STATUS_LABEL[w.status] || w.status} · {w.conditions_using_field} {w.conditions_using_field === 1 ? 'condition' : 'conditions'}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No workflow references this field, so removing it will not affect automation.</p>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WorkflowFieldUsage;
