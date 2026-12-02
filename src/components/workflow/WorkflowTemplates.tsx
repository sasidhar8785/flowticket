import React, { useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  AlertTriangle, BookOpen, Bot, Boxes, CheckCircle2, Clock, Eye, Loader2, MessageSquare, Plug, Route, Search, ShieldCheck, Sparkles, Star, Wrench, Zap
} from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { workflowService, type Workflow } from '@/services/WorkflowService';
import { WORKFLOW_TEMPLATES, TEMPLATE_CATEGORIES, cloneDefinition, type TemplateCategory, type WorkflowTemplateDef } from './templates/catalog';
import { definitionToItems, type BuilderKind, type WorkflowItemLike } from './hub/definitions';
import { BUILDER_MODES } from './hub/modes';
import { problemsFor } from './hub/persist';
import { WorkflowTemplatesGallery as ServerTemplatesGallery } from './WorkflowTemplatesGallery';
import { getErrorMessage } from '@/lib/form-errors';

const CATEGORY_ICONS: Record<TemplateCategory, React.ComponentType<{ className?: string }>> = {
  Escalation: AlertTriangle,
  Routing: Route,
  Communication: MessageSquare,
  SLA: Clock,
  Approvals: ShieldCheck,
  'Customer experience': Star,
  Integrations: Plug,
  'AI and knowledge': Bot,
  'IT operations': Wrench
};

const COMPLEXITY_STYLE: Record<string, string> = {
  low: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300',
  medium: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  high: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
};

/** Older canvases (drag-and-drop items) read templates in this shape; it is derived from the real definitions. */
export interface LegacyWorkflowTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  icon: React.ComponentType<{ className?: string }>;
  complexity: 'low' | 'medium' | 'high';
  nodes: WorkflowItemLike[];
  connections: Array<{ from: string; to: string }>;
}

export const workflowTemplates: LegacyWorkflowTemplate[] = WORKFLOW_TEMPLATES.map((t) => {
  const nodes = definitionToItems({ nodes: t.definition.nodes, edges: t.definition.edges });
  return {
    id: t.id, name: t.name, description: t.description, category: t.category, icon: CATEGORY_ICONS[t.category] || Zap, complexity: t.complexity,
    nodes,
    connections: nodes.flatMap((n) => n.connections.map((to) => ({ from: n.id, to })))
  };
});

interface TemplateGalleryProps {
  /** `create`: "Use template" stores a draft workflow. `pick`: hands the template to the canvas that opened the gallery. */
  mode?: 'create' | 'pick';
  onCreated?: (workflow: Workflow, builder: BuilderKind) => void;
  onPick?: (template: LegacyWorkflowTemplate) => void;
  /** Also list the templates shared by administrators through the workflow service. */
  includeShared?: boolean;
}

/** Template gallery: search, category filter, preview, and "Use template" that creates a working draft. */
export const TemplateGallery: React.FC<TemplateGalleryProps> = ({ mode = 'create', onCreated, onPick, includeShared = false }) => {
  const { toast } = useToast();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'All' | TemplateCategory>('All');
  const [preview, setPreview] = useState<WorkflowTemplateDef | null>(null);
  const [selected, setSelected] = useState<WorkflowTemplateDef | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return WORKFLOW_TEMPLATES.filter((t) => (category === 'All' || t.category === category)
      && (!q || `${t.name} ${t.description} ${t.tags.join(' ')} ${t.category}`.toLowerCase().includes(q)));
  }, [query, category]);

  const choose = (t: WorkflowTemplateDef) => {
    if (mode === 'pick') {
      onPick?.(workflowTemplates.find((x) => x.id === t.id)!);
      return;
    }
    setSelected(t);
    setName(t.name);
    setDescription(t.description);
    setError(null);
    setPreview(null);
  };

  const create = async () => {
    if (!selected) return;
    const definition = cloneDefinition(selected);
    const problems = problemsFor({ name, definition });
    if (problems.length) { setError(problems[0]); return; }
    setSaving(true);
    setError(null);
    try {
      const saved = await workflowService.createWorkflow({
        name: name.trim(), description: description.trim() || undefined, definition, status: 'draft', tags: ['template', selected.id]
      });
      toast({ title: 'Draft created', description: `"${saved.name || name.trim()}" is paused. Review it, then turn it on.` });
      setSelected(null);
      onCreated?.(saved, selected.builder);
    } catch (e) {
      setError(getErrorMessage(e, 'The workflow could not be created.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="template-gallery">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h3 className="text-lg font-semibold">Templates</h3>
          <p className="text-sm text-muted-foreground">Start from a working workflow instead of a blank canvas. Using one creates a paused draft you can edit.</p>
        </div>
        <div className="relative w-full md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input aria-label="Search templates" className="h-11 pl-9" placeholder="Search templates" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Template categories">
        {(['All', ...TEMPLATE_CATEGORIES] as const).map((c) => (
          <Button key={c} type="button" size="sm" variant={category === c ? 'default' : 'outline'} className="min-h-[44px]" aria-pressed={category === c} onClick={() => setCategory(c)}>
            {c}
          </Button>
        ))}
      </div>

      {shown.length === 0 ? (
        <Card><CardContent className="py-10 text-center">
          <Boxes className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
          <p className="font-medium">No templates match</p>
          <p className="mb-3 text-sm text-muted-foreground">Try a different word or choose All categories.</p>
          <Button variant="outline" className="min-h-[44px]" onClick={() => { setQuery(''); setCategory('All'); }}>Clear filters</Button>
        </CardContent></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((t) => {
            const Icon = CATEGORY_ICONS[t.category] || Zap;
            return (
              <Card key={t.id} className="flex flex-col" data-testid={`template-${t.id}`}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-primary/10 p-2 text-primary"><Icon className="h-5 w-5" /></span>
                      <CardTitle className="text-base leading-tight">{t.name}</CardTitle>
                    </div>
                    <Badge className={`shrink-0 capitalize ${COMPLEXITY_STYLE[t.complexity]}`}>{t.complexity}</Badge>
                  </div>
                  <Badge variant="outline" className="w-fit">{t.category}</Badge>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col justify-between gap-4">
                  <div className="space-y-2">
                    <p className="text-sm text-muted-foreground">{t.description}</p>
                    {t.requires && <p className="text-sm"><span className="font-medium">Needs: </span><span className="text-muted-foreground">{t.requires}</span></p>}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm text-muted-foreground">{t.definition.nodes.length} steps</span>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" variant="outline" className="min-h-[44px]" onClick={() => setPreview(t)} aria-label={`Preview ${t.name}`}>
                        <Eye className="mr-1 h-4 w-4" aria-hidden="true" />Preview
                      </Button>
                      <Button type="button" size="sm" className="min-h-[44px]" onClick={() => choose(t)} aria-label={`Use template ${t.name}`}>
                        <Sparkles className="mr-1 h-4 w-4" aria-hidden="true" />{mode === 'pick' ? 'Use here' : 'Use template'}
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {includeShared && mode === 'create' && (
        <div className="space-y-3 border-t pt-6">
          <h3 className="flex items-center gap-2 text-lg font-semibold"><BookOpen className="h-5 w-5" aria-hidden="true" />Shared by your workspace</h3>
          <ServerTemplatesGallery onCreated={(w) => onCreated?.(w, 'enterprise-canvas')} />
        </div>
      )}

      <Dialog open={Boolean(preview)} onOpenChange={(o) => { if (!o) setPreview(null); }}>
        <DialogContent className="max-w-lg">
          {preview && (
            <>
              <DialogHeader>
                <DialogTitle>{preview.name}</DialogTitle>
                <DialogDescription>{preview.description}</DialogDescription>
              </DialogHeader>
              <ol className="space-y-2" aria-label="What this workflow does">
                {preview.steps.map((s, i) => (
                  <li key={s} className="flex items-start gap-3 text-sm">
                    <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-medium text-primary">{i + 1}</span>
                    <span>{s}</span>
                  </li>
                ))}
              </ol>
              {preview.requires && <Alert><AlertDescription>Needs: {preview.requires}</AlertDescription></Alert>}
              <p className="text-sm text-muted-foreground">Opens in: {BUILDER_MODES[preview.builder].label}</p>
              <DialogFooter>
                <Button variant="outline" className="min-h-[44px]" onClick={() => setPreview(null)}>Close</Button>
                <Button className="min-h-[44px]" onClick={() => choose(preview)}>{mode === 'pick' ? 'Use here' : 'Use template'}</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(selected)} onOpenChange={(o) => { if (!o) setSelected(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create from "{selected?.name}"</DialogTitle>
            <DialogDescription>It starts paused. Nothing runs until you turn it on.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="tpl-name">Name</Label>
              <Input id="tpl-name" className="h-11" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} aria-invalid={!name.trim()} />
              {!name.trim() && <p role="alert" className="text-sm text-destructive">Give the workflow a name</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tpl-desc">Description</Label>
              <Textarea id="tpl-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          </div>
          <DialogFooter>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setSelected(null)}>Cancel</Button>
            <Button className="min-h-[44px]" onClick={create} disabled={saving || !name.trim()}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="mr-2 h-4 w-4" aria-hidden="true" />}
              {saving ? 'Creating' : 'Create draft'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

interface WorkflowTemplatesProps {
  onSelectTemplate: (template: LegacyWorkflowTemplate) => void;
  onClose: () => void;
}

/** The gallery inside the legacy drag-and-drop canvas: picking a template fills that canvas. */
export const WorkflowTemplates: React.FC<WorkflowTemplatesProps> = ({ onSelectTemplate, onClose }) => (
  <div className="space-y-4">
    <div className="flex justify-end"><Button variant="outline" className="min-h-[44px]" onClick={onClose}>Close</Button></div>
    <TemplateGallery mode="pick" onPick={onSelectTemplate} />
  </div>
);

export { WORKFLOW_TEMPLATES };
export default TemplateGallery;
