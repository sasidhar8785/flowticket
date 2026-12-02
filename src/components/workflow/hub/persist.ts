import { workflowService, type Workflow } from '@/services/WorkflowService';
import { validateDefinition } from './definitions';

export class WorkflowValidationError extends Error {
  problems: string[];
  constructor(problems: string[]) {
    super(problems[0] || 'The workflow has problems');
    this.name = 'WorkflowValidationError';
    this.problems = problems;
  }
}

export interface SaveWorkflowInput {
  /** Existing workflow id (a real UUID). Anything else creates a new workflow. */
  id?: string | null;
  name: string;
  description?: string;
  active: boolean;
  definition: Record<string, any>;
  tags?: string[];
}

export const isSavedId = (id?: string | null): id is string => Boolean(id) && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id));

/** Problems that stop a workflow from being saved: a name, a runnable graph and valid settings on every step. */
export function problemsFor(input: Pick<SaveWorkflowInput, 'name' | 'definition'>): string[] {
  const problems: string[] = [];
  if (!input.name.trim()) problems.push('Give the workflow a name');
  if (input.name.trim().length > 100) problems.push('The name can be at most 100 characters');
  problems.push(...validateDefinition(input.definition as any));
  return problems;
}

/** Create or update a workflow with a definition the engine can run. Throws WorkflowValidationError for bad input. */
export async function saveWorkflow(input: SaveWorkflowInput): Promise<Workflow> {
  const problems = problemsFor(input);
  if (problems.length) throw new WorkflowValidationError(problems);
  const payload = {
    name: input.name.trim(),
    description: input.description?.trim() || undefined,
    definition: input.definition,
    status: input.active ? 'active' : 'draft',
    tags: input.tags?.length ? input.tags : [String(input.definition?.metadata?.builderType || 'workflow') + '-workflow']
  };
  return isSavedId(input.id)
    ? workflowService.updateWorkflow(input.id, payload as any)
    : workflowService.createWorkflow(payload);
}
