import { describe, it, expect } from 'vitest';
import { renderCannedBody, buildRenderContext, unknownPlaceholders, CANNED_PLACEHOLDERS } from '../../microservices/ticket-service/routes/canned-render.js';

const ticket = { id: 'TICK-007', title: 'VPN down', status: 'open', priority: 'high', requester_name: 'Dana', requester_email: 'dana@x.io', assignee_name: 'Lee' };

describe('canned response rendering', () => {
  it('fills known placeholders, with or without spaces', () => {
    const ctx = buildRenderContext({ ticket, agent: { name: 'Sam', email: 'sam@x.io' }, tenantName: 'Acme' });
    expect(renderCannedBody('Hi {{requester.name}}, {{ agent.name }} here about {{ticket.id}} ({{ticket.title}}) at {{tenant.name}}.', ctx))
      .toBe('Hi Dana, Sam here about TICK-007 (VPN down) at Acme.');
  });

  it('falls back to the creator when the ticket has no requester fields', () => {
    const ctx = buildRenderContext({ ticket: { id: 'T', creator_name: 'Creator', creator_email: 'c@x.io' }, agent: {} });
    expect(ctx['requester.name']).toBe('Creator');
    expect(ctx['requester.email']).toBe('c@x.io');
  });

  it('leaves unknown placeholders untouched and blanks known ones without a value', () => {
    const out = renderCannedBody('{{ticket.nope}} [{{assignee.name}}]', buildRenderContext({ ticket: { id: 'T' }, agent: {} }));
    expect(out).toBe('{{ticket.nope}} []');
  });

  it('greets "there" when the requester name is unknown', () => {
    expect(renderCannedBody('Hi {{requester.name}},', {})).toBe('Hi there,');
  });

  it('does not re-expand values or run code', () => {
    const out = renderCannedBody('{{ticket.title}}', { 'ticket.title': '{{agent.name}} ${process.exit()} <b>x</b>', 'agent.name': 'LEAK' });
    expect(out).toBe('{{agent.name}} ${process.exit()} <b>x</b>');
  });

  it('reports unknown placeholders for authoring feedback', () => {
    expect(unknownPlaceholders('{{ticket.id}} {{foo.bar}} {{foo.bar}}')).toEqual(['foo.bar']);
    expect(CANNED_PLACEHOLDERS.map((p) => p.key)).toContain('agent.name');
  });
});
