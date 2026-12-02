import { describe, it, expect } from 'vitest';
import {
  CUSTOMER_TIER_OPTIONS, DOMAIN_TRIGGER_TYPES, SUPPORTED_TRIGGER_TYPES, cleanDomainTriggerConfig, isDomainTrigger, validateCanvasSettings,
  validateDomainTriggerConfig, validateTriggerConfig
} from '@/components/workflow/nodeValidation';
import { describeDomainTrigger } from '@/components/workflow/nodes/DomainTriggerFields';
import { buildWorkflowDefinition, triggerTypeOf } from '@/components/workflow/canvasDefinition';
import { TRIGGER_TYPE_VALUES, DOMAIN_EVENT_TYPES } from '../../../backend-ex/microservices/workflow-service/triggerTypes.js';

const UUID = '3f2b9c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

describe('domain triggers are offered and match the engine', () => {
  it.each(['comment_added', 'assignee_changed', 'customer_tier_changed', 'sla_breach', 'escalation_due'])('%s is a supported trigger the engine fires', (type) => {
    expect(SUPPORTED_TRIGGER_TYPES.some((t) => t.value === type)).toBe(true);
    expect(TRIGGER_TYPE_VALUES).toContain(type);
    expect(DOMAIN_EVENT_TYPES).toContain(type);
    expect(isDomainTrigger(type)).toBe(true);
    expect(validateTriggerConfig({ triggerType: type })).toBeNull();
  });

  it('every trigger the builders offer is known to the engine', () => {
    for (const t of SUPPORTED_TRIGGER_TYPES) expect(TRIGGER_TYPE_VALUES, t.value).toContain(t.value);
    expect([...DOMAIN_TRIGGER_TYPES].sort()).toEqual([...DOMAIN_EVENT_TYPES].sort());
  });

  it('labels are sentence case', () => {
    for (const t of SUPPORTED_TRIGGER_TYPES) expect(t.label).not.toMatch(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/);
  });

  it('customer tier options match the ticket-service values', () => {
    expect(CUSTOMER_TIER_OPTIONS.map((o) => o.value)).toEqual(['enterprise', 'premium', 'standard', 'basic', 'trial']);
  });
});

describe('domain trigger validation', () => {
  it('comment_added', () => {
    expect(validateDomainTriggerConfig({ triggerType: 'comment_added', commentVisibility: 'internal', commentAuthor: 'requester', containsText: 'vpn' })).toBeNull();
    expect(validateDomainTriggerConfig({ triggerType: 'comment_added', commentVisibility: 'secret' })).toMatch(/public replies/);
    expect(validateDomainTriggerConfig({ triggerType: 'comment_added', commentAuthor: 'bot' })).toMatch(/who wrote/);
    expect(validateDomainTriggerConfig({ triggerType: 'comment_added', containsText: 'x'.repeat(201) })).toMatch(/200/);
  });

  it('assignee_changed accepts any / unassigned / assigned / a user id', () => {
    expect(validateDomainTriggerConfig({ triggerType: 'assignee_changed', toAssignee: 'unassigned', fromAssignee: UUID })).toBeNull();
    expect(validateDomainTriggerConfig({ triggerType: 'assignee_changed', toAssignee: 'assigned', fromAssignee: 'any' })).toBeNull();
    expect(validateDomainTriggerConfig({ triggerType: 'assignee_changed', toAssignee: 'bob' })).toMatch(/new assignee/);
    expect(validateDomainTriggerConfig({ triggerType: 'assignee_changed', fromAssignee: 'bob' })).toMatch(/previous assignee/);
  });

  it('customer_tier_changed', () => {
    expect(validateDomainTriggerConfig({ triggerType: 'customer_tier_changed', toTier: 'enterprise', fromTier: 'any' })).toBeNull();
    expect(validateDomainTriggerConfig({ triggerType: 'customer_tier_changed', toTier: 'gold' })).toMatch(/new tier/);
    expect(validateDomainTriggerConfig({ triggerType: 'customer_tier_changed', fromTier: 'gold' })).toMatch(/previous tier/);
  });

  it('sla_breach and escalation_due', () => {
    expect(validateDomainTriggerConfig({ triggerType: 'sla_breach', breachTypes: ['resolution'] })).toBeNull();
    expect(validateDomainTriggerConfig({ triggerType: 'sla_breach', breachTypes: ['nope'] })).toMatch(/SLA targets/);
    expect(validateDomainTriggerConfig({ triggerType: 'escalation_due' })).toBeNull();
  });

  it('the ticket filter is validated for every domain trigger', () => {
    expect(validateDomainTriggerConfig({ triggerType: 'escalation_due', ticketFilter: { statuses: ['open'], priorities: ['high'], customerTiers: ['premium'], category: 'Network' } })).toBeNull();
    expect(validateDomainTriggerConfig({ triggerType: 'escalation_due', ticketFilter: { statuses: ['bogus'] } })).toMatch(/statuses/);
    expect(validateDomainTriggerConfig({ triggerType: 'escalation_due', ticketFilter: { priorities: ['urgent'] } })).toMatch(/priorities/);
    expect(validateDomainTriggerConfig({ triggerType: 'escalation_due', ticketFilter: { customerTiers: ['gold'] } })).toMatch(/tiers/);
  });

  it('a canvas with an invalid domain trigger is reported with the node label', () => {
    const problems = validateCanvasSettings([{ id: 't', type: 'trigger', data: { label: 'Trigger', config: { triggerType: 'customer_tier_changed', toTier: 'gold' } } }]);
    expect(problems).toEqual(['Trigger: Choose a valid new tier']);
  });
});

describe('saving a domain trigger', () => {
  it('keeps only the settings of the chosen type and drops empty / "any" values', () => {
    expect(cleanDomainTriggerConfig({
      triggerType: 'comment_added', commentVisibility: 'any', commentAuthor: 'requester', containsText: '  refund ', toTier: 'premium', breachTypes: ['resolution'], intervalMinutes: 60,
      ticketFilter: { statuses: [], priorities: ['high'], unassigned: false, category: ' Network ' }
    })).toEqual({ triggerType: 'comment_added', commentAuthor: 'requester', containsText: 'refund', ticketFilter: { priorities: ['high'], category: 'Network' } });
    expect(cleanDomainTriggerConfig({ triggerType: 'customer_tier_changed', toTier: 'enterprise', fromTier: 'any', toAssignee: UUID })).toEqual({ triggerType: 'customer_tier_changed', toTier: 'enterprise' });
    expect(cleanDomainTriggerConfig({ triggerType: 'sla_breach', breachTypes: [] })).toEqual({ triggerType: 'sla_breach' });
    expect(cleanDomainTriggerConfig({ triggerType: 'assignee_changed', toAssignee: 'unassigned', ticketFilter: { customerTiers: ['enterprise'], unassigned: true } }))
      .toEqual({ triggerType: 'assignee_changed', toAssignee: 'unassigned', ticketFilter: { customerTiers: ['enterprise'], unassigned: true } });
  });

  it('the definition carries the trigger type the engine selects workflows by', () => {
    const nodes = [{ id: 't', type: 'trigger', position: { x: 0, y: 0 }, data: { label: 'Trigger', config: { triggerType: 'sla_breach', breachTypes: ['resolution'] } } }] as any;
    expect(triggerTypeOf(nodes)).toBe('sla_breach');
    expect(buildWorkflowDefinition(nodes, []).triggerType).toBe('sla_breach');
  });

  it('describes the trigger on the node card', () => {
    expect(describeDomainTrigger({ triggerType: 'comment_added', commentVisibility: 'public', commentAuthor: 'requester', containsText: 'vpn' })).toBe('Public replies by the requester containing "vpn"');
    expect(describeDomainTrigger({ triggerType: 'customer_tier_changed', toTier: 'enterprise' })).toBe('Changed to enterprise');
    expect(describeDomainTrigger({ triggerType: 'sla_breach', breachTypes: ['first_response'] })).toBe('First response missed');
    expect(describeDomainTrigger({ triggerType: 'assignee_changed', toAssignee: 'unassigned' })).toBe('Assigned to nobody');
    expect(describeDomainTrigger({ triggerType: 'escalation_due' })).toBe('Escalation time reached');
  });
});
