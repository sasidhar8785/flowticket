import { describe, it, expect } from 'vitest';
import { slaChip } from './sla';
import type { BoardCard } from '@/services/BoardService';

const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600000).toISOString();
const card = (over: Partial<BoardCard>): BoardCard => ({ id: 'TICK-1', title: 't', position: 0, ticket_id: 'TICK-1', status: 'open', sla_due_at: hoursFromNow(30), ...over });

describe('slaChip', () => {
  it('says nothing for board-only cards, tickets without an SLA and finished tickets', () => {
    expect(slaChip(card({ ticket_id: null as unknown as undefined }))).toBeNull();
    expect(slaChip(card({ sla_due_at: null }))).toBeNull();
    expect(slaChip(card({ status: 'resolved', sla_breached: true }))).toBeNull();
    expect(slaChip(card({ status: 'cancelled' }))).toBeNull();
  });

  it('shows a paused clock (waiting on the customer) before anything else', () => {
    expect(slaChip(card({ status: 'waiting', sla_paused: true, sla_breached: true }))).toEqual({ label: 'SLA paused', tone: 'muted' });
  });

  it('flags breached and overdue tickets', () => {
    expect(slaChip(card({ sla_breached: true }))?.label).toBe('SLA breached');
    expect(slaChip(card({ sla_due_at: hoursFromNow(-2) }))).toEqual({ label: 'SLA breached', tone: 'bad' });
  });

  it('counts down in the unit that fits', () => {
    expect(slaChip(card({ sla_due_at: new Date(Date.now() + 20 * 60000).toISOString() }))?.tone).toBe('bad');
    expect(slaChip(card({ sla_due_at: hoursFromNow(2.5) }))).toEqual({ label: 'SLA due in 2 h', tone: 'warn' });
    expect(slaChip(card({ sla_due_at: hoursFromNow(10.5) }))?.tone).toBe('muted');
    expect(slaChip(card({ sla_due_at: hoursFromNow(50) }))?.label).toBe('SLA due in 2 d');
  });
});
