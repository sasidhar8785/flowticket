import { describe, expect, it } from 'vitest';
import { WORKFLOW_TEMPLATES, TEMPLATE_CATEGORIES, cloneDefinition } from '@/components/workflow/templates/catalog';
import { validateWorkflowNodes, getActionDefinition, readActionConfig } from '@/components/workflow/actionCatalog';
import { validateCanvasSettings } from '@/components/workflow/nodeValidation';
import { validateDefinition } from '@/components/workflow/hub/definitions';

/** every node can be reached from the trigger (what the engine walks) */
function reachable(def: { nodes: any[]; edges: any[] }) {
  const trigger = def.nodes.find((n) => n.type === 'trigger');
  const seen = new Set<string>([trigger.id]);
  const stack = [trigger.id];
  while (stack.length) {
    const id = stack.pop()!;
    for (const e of def.edges) if (e.source === id && !seen.has(e.target)) { seen.add(e.target); stack.push(e.target); }
  }
  return seen;
}

describe('workflow templates', () => {
  it('ships a rich gallery', () => {
    expect(WORKFLOW_TEMPLATES.length).toBeGreaterThanOrEqual(12);
    expect(TEMPLATE_CATEGORIES.length).toBeGreaterThanOrEqual(5);
    expect(new Set(WORKFLOW_TEMPLATES.map((t) => t.id)).size).toBe(WORKFLOW_TEMPLATES.length);
  });

  it('covers the restored actions and inbound triggers', () => {
    const actionTypes = new Set<string>();
    const triggerTypes = new Set<string>();
    for (const t of WORKFLOW_TEMPLATES) for (const n of t.definition.nodes) {
      if (n.type === 'action') actionTypes.add(readActionConfig(n.data.config).actionType);
      if (n.type === 'trigger') triggerTypes.add(n.data.config.triggerType);
    }
    for (const a of ['ai_classify', 'ai_suggest', 'send_survey', 'create_channel', 'archive_channel', 'data_transform', 'custom_script', 'cmdb_update', 'update_metrics', 'create_document']) {
      expect(actionTypes, a).toContain(a);
    }
    expect(triggerTypes).toContain('webhook');
    expect(triggerTypes).toContain('api_call');
    expect(triggerTypes).toContain('schedule');
  });

  for (const t of WORKFLOW_TEMPLATES) {
    describe(t.name, () => {
      const def = t.definition;

      it('has exactly one trigger and every step is connected to it', () => {
        expect(def.nodes.filter((n) => n.type === 'trigger')).toHaveLength(1);
        expect(def.triggerType).toBe(def.nodes.find((n) => n.type === 'trigger')!.data.config!.triggerType);
        const ids = new Set(def.nodes.map((n) => n.id));
        for (const e of def.edges) { expect(ids.has(e.source)).toBe(true); expect(ids.has(e.target)).toBe(true); }
        expect(reachable(def).size).toBe(def.nodes.length);
        expect(def.nodes.length).toBeGreaterThanOrEqual(2);
      });

      it('has valid settings on every step (same checks as the builders)', () => {
        expect(validateWorkflowNodes(def.nodes)).toEqual([]);
        expect(validateCanvasSettings(def.nodes)).toEqual([]);
        expect(validateDefinition(def)).toEqual([]);
      });

      it('only uses actions the catalog knows', () => {
        for (const n of def.nodes.filter((x) => x.type === 'action')) {
          expect(getActionDefinition(readActionConfig(n.data.config).actionType), n.id).toBeTruthy();
        }
      });

      it('condition nodes branch with true and false handles only', () => {
        for (const e of def.edges) {
          const from = def.nodes.find((n) => n.id === e.source)!;
          if (from.type === 'condition') expect(['true', 'false']).toContain(e.sourceHandle);
          else expect(e.sourceHandle).toBeUndefined();
        }
      });

      it('clones without sharing references', () => {
        const copy = cloneDefinition(t);
        copy.nodes[0].data.label = 'changed';
        expect(t.definition.nodes[0].data.label).not.toBe('changed');
      });
    });
  }
});
