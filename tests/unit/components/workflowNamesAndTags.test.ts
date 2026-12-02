import { describe, it, expect } from 'vitest';
import { suffixedName } from '@/services/WorkflowService';
import { validateActionConfig, getActionDefinition, canonicalActionType } from '@/components/workflow/actionCatalog';

describe('duplicate workflow names', () => {
  it('adds and replaces a numeric suffix', () => {
    expect(suffixedName('Escalate VIP', 2)).toBe('Escalate VIP (2)');
    expect(suffixedName('Escalate VIP (2)', 3)).toBe('Escalate VIP (3)');
  });
});

describe('remove_tags form', () => {
  it('exists, is reachable through the old name and validates', () => {
    expect(getActionDefinition('remove_tags')?.label).toBe('Remove tags');
    expect(canonicalActionType('remove_tag')).toBe('remove_tags');
    expect(validateActionConfig('remove_tags', {}).tags).toMatch(/required/i);
    expect(validateActionConfig('remove_tags', { tags: 'a, b' })).toEqual({});
    expect(validateActionConfig('remove_tags', { tags: Array.from({ length: 21 }, (_, i) => `t${i}`).join(',') }).tags).toMatch(/20/);
  });
});
