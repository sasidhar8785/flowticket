import { describe, expect, it } from 'vitest';
import { resolveEditor } from '@/components/workflow/hub/resolveEditor';
import { WORKFLOW_TEMPLATES } from '@/components/workflow/templates/catalog';
import { chainToDefinition, graphToChain, itemsToDefinition } from '@/components/workflow/hub/definitions';

describe('resolveEditor', () => {
  it('opens a workflow in the builder that made it', () => {
    expect(resolveEditor(chainToDefinition({ triggerType: 'manual', steps: [{ actionType: 'add_comment', config: { comment: 'x' } }], builder: 'unified' })).kind).toBe('unified');
    expect(resolveEditor(itemsToDefinition([], 'enhanced')).kind).toBe('enhanced');
    expect(resolveEditor({ nodes: [], edges: [], metadata: { builderType: 'professional' } }).kind).toBe('professional');
  });

  it('opens plain graphs in the visual canvas', () => {
    expect(resolveEditor({ nodes: [], edges: [] })).toMatchObject({ kind: 'enterprise-canvas' });
  });

  it('opens a linear template in the unified builder with its lists', () => {
    const t = WORKFLOW_TEMPLATES.find((x) => x.id === 'vip-priority')!;
    const r = resolveEditor(t.definition);
    expect(r.kind).toBe('unified');
    expect(r.chain!.conditions).toHaveLength(1);
    expect(r.chain!.steps.map((s) => s.actionType)).toEqual(['update_ticket', 'assign_team', 'send_notification']);
  });

  it('falls back to the canvas for branches and schedule filters', () => {
    const branching = WORKFLOW_TEMPLATES.find((x) => x.id === 'webhook-intake')!;
    expect(graphToChain(branching.definition)).toBeNull();
    const filtered = WORKFLOW_TEMPLATES.find((x) => x.id === 'stale-ticket-follow-up')!;
    expect(resolveEditor({ ...filtered.definition, builderState: {}, metadata: { builderType: 'unified' } }).fallback).toBe(true);
  });

  it('every template resolves to a builder that can show it', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const r = resolveEditor(t.definition);
      expect(['unified', 'enterprise-canvas', 'professional', 'enhanced']).toContain(r.kind);
      if (r.kind === 'unified') expect(r.chain).toBeTruthy();
    }
  });
});
