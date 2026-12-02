import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { AlertCircle, BookOpen, CheckCircle2, ChevronDown, ChevronUp, Clock, GitBranch, Loader2, Route, ShieldCheck, Sparkles, Users, Workflow as WorkflowIcon, Zap } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { workflowService, type Workflow, type WorkflowTemplate } from '@/services/WorkflowService';
import { getErrorMessage } from '@/lib/form-errors';

const CATEGORY_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Escalation: Zap,
  Routing: Route,
  Communication: Users,
  SLA: Clock,
  Knowledge: BookOpen,
  Approvals: ShieldCheck
};

const TRIGGER_LABELS: Record<string, string> = {
  ticket_created: 'When a ticket is created',
  ticket_updated: 'When a ticket is updated',
  manual: 'Started manually',
  schedule: 'On a schedule'
};

interface WorkflowTemplatesGalleryProps {
  /** Called after a workflow was created from a template (it starts as a draft). */
  onCreated: (workflow: Workflow) => void;
}

/** Pre-built workflows, served by the workflow service. Using one creates an inactive draft you can review and edit. */
export const WorkflowTemplatesGallery: React.FC<WorkflowTemplatesGalleryProps> = ({ onCreated }) => {
  const { toast } = useToast();
  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<string>('All');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selected, setSelected] = useState<WorkflowTemplate | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setTemplates(await workflowService.getWorkflowTemplates());
    } catch (err) {
      setError(getErrorMessage(err, 'Could not load templates.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const categories = useMemo(
    () => ['All', ...Array.from(new Set(templates.map((t) => t.category).filter((c): c is string => Boolean(c))))],
    [templates]
  );
  const visible = templates.filter((t) => category === 'All' || t.category === category);

  const openUse = (template: WorkflowTemplate) => {
    setSelected(template);
    setName(template.name);
    setDescription(template.description || '');
    setFormError(null);
  };

  const create = async () => {
    if (!selected) return;
    if (!name.trim()) {
      setFormError('Give the workflow a name.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const workflow = await workflowService.createWorkflowFromTemplate(selected.id, name.trim(), { description: description.trim() || undefined });
      toast({ title: 'Workflow added as a draft', description: `Review "${workflow.name || name}" and switch it on when you are ready.` });
      setSelected(null);
      onCreated(workflow);
    } catch (err) {
      setFormError(getErrorMessage(err, 'Could not create the workflow.'));
    } finally {
      setSaving(false);
    }
  };

  const steps = (t: WorkflowTemplate) => (t.definition?.nodes || []).filter((n) => n.type !== 'trigger');

  if (loading) {
    return (
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" aria-busy="true" aria-label="Loading templates">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-52 rounded-xl" />)}
      </div>
    );
  }

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Templates could not be loaded</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {error}
          <Button variant="outline" size="sm" className="min-h-[44px]" onClick={load}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  if (templates.length === 0) {
    return (
      <Card>
        <CardContent className="py-12 text-center">
          <Sparkles className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <h3 className="mb-1 text-lg font-medium">No templates available</h3>
          <p className="text-muted-foreground">Create a workflow from scratch with the Create workflow button.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter templates by category">
        {categories.map((c) => (
          <Button
            key={c}
            variant={category === c ? 'default' : 'outline'}
            className="min-h-[44px] rounded-full"
            aria-pressed={category === c}
            onClick={() => setCategory(c)}
          >
            {c}
          </Button>
        ))}
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {visible.map((template) => {
          const Icon = (template.category && CATEGORY_ICONS[template.category]) || WorkflowIcon;
          const templateSteps = steps(template);
          const isOpen = expanded === template.id;
          return (
            <Card key={template.id} className="flex flex-col">
              <CardHeader className="pb-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  {template.category && <Badge variant="secondary">{template.category}</Badge>}
                </div>
                <CardTitle className="text-lg">{template.name}</CardTitle>
                <CardDescription>{template.description}</CardDescription>
              </CardHeader>
              <CardContent className="mt-auto space-y-3">
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <GitBranch className="h-4 w-4" aria-hidden="true" />
                  {TRIGGER_LABELS[template.definition?.triggerType || ''] || 'Custom trigger'} · {templateSteps.length} {templateSteps.length === 1 ? 'step' : 'steps'}
                </p>
                {isOpen && (
                  <ol className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm" aria-label={`Steps of ${template.name}`}>
                    {templateSteps.map((node, index) => (
                      <li key={node.id} className="flex items-start gap-2">
                        <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-background text-xs font-medium">{index + 1}</span>
                        <span>{node.data?.label || node.type}</span>
                      </li>
                    ))}
                  </ol>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button className="min-h-[44px] flex-1" onClick={() => openUse(template)}>Use template</Button>
                  <Button
                    variant="ghost"
                    className="min-h-[44px]"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? null : template.id)}
                  >
                    {isOpen ? <ChevronUp className="mr-1 h-4 w-4" aria-hidden="true" /> : <ChevronDown className="mr-1 h-4 w-4" aria-hidden="true" />}
                    {isOpen ? 'Hide steps' : 'View steps'}
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !saving) setSelected(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Use “{selected?.name}”</DialogTitle>
            <DialogDescription>
              This adds a draft workflow to your workspace. Nothing runs until you review it and switch it on.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="template-workflow-name">Workflow name</Label>
              <Input id="template-workflow-name" className="min-h-[44px]" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="template-workflow-description">Description</Label>
              <Textarea id="template-workflow-description" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            {formError && (
              <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />{formError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" disabled={saving} onClick={() => setSelected(null)}>Cancel</Button>
            <Button className="min-h-[44px]" disabled={saving} onClick={create}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />}
              Add workflow
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default WorkflowTemplatesGallery;
