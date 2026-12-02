import type { BoardCard } from '@/services/BoardService';

/** SLA state of a ticket card in plain words, or null when there is nothing to say (finished tickets, no SLA). */
export const slaChip = (card: BoardCard): { label: string; tone: 'bad' | 'warn' | 'muted' } | null => {
  if (!card.ticket_id || !card.sla_due_at) return null;
  if (['resolved', 'closed', 'cancelled'].includes(card.status || '')) return null;
  if (card.sla_paused) return { label: 'SLA paused', tone: 'muted' };
  const due = new Date(card.sla_due_at).getTime();
  const left = due - Date.now();
  if (card.sla_breached || left < 0) return { label: 'SLA breached', tone: 'bad' };
  const hours = Math.floor(left / 3600000);
  if (hours < 1) return { label: `SLA due in ${Math.max(1, Math.round(left / 60000))} min`, tone: 'bad' };
  if (hours < 24) return { label: `SLA due in ${hours} h`, tone: hours < 4 ? 'warn' : 'muted' };
  return { label: `SLA due in ${Math.floor(hours / 24)} d`, tone: 'muted' };
};
