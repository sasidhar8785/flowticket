import React, { useEffect, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import UserService from '@/services/userService';
import { CUSTOMER_TIER_OPTIONS, SLA_BREACH_TYPE_OPTIONS } from '../nodeValidation';

type Cfg = Record<string, any>;

const STATUS_OPTIONS = [['open', 'Open'], ['in_progress', 'In progress'], ['waiting', 'Waiting'], ['resolved', 'Resolved'], ['closed', 'Closed']];
const PRIORITY_OPTIONS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['critical', 'Critical']];

export const DOMAIN_TRIGGER_HELP: Record<string, string> = {
  comment_added: 'Starts when someone adds a comment to a ticket. The comment text is available as {{event.comment.body}}.',
  assignee_changed: 'Starts when a ticket is assigned, reassigned or unassigned. Use {{event.from}} and {{event.to}} for the user ids.',
  customer_tier_changed: 'Starts when staff change the customer tier of a ticket. Use {{event.from}} and {{event.to}}.',
  sla_breach: 'Starts when the SLA system records a missed first response or resolution target. Use {{event.breachType}} and {{event.minutesOverdue}}.',
  escalation_due: 'Starts when a ticket reaches the escalation time of its SLA policy and is still unresolved. Use {{event.policyName}} and {{event.minutesOverdue}}.'
};

const ANY = 'any';
const toggle = (list: string[] | undefined, value: string) => ((list || []).includes(value) ? (list || []).filter((v) => v !== value) : [...(list || []), value]);

/** People that can be picked as assignee (best effort: without the list a user id can still be typed). */
function useAgents() {
  const [agents, setAgents] = useState<Array<{ id: string; name: string }> | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    UserService.getAgents()
      .then((rows) => { if (alive) setAgents(rows.map((u: any) => ({ id: String(u.id), name: u.name || u.email || String(u.id) }))); })
      .catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []);
  return { agents, failed };
}

const AssigneeSelect: React.FC<{ id: string; label: string; value: any; onChange: (v: string) => void }> = ({ id, label, value, onChange }) => {
  const { agents, failed } = useAgents();
  const v = String(value || ANY);
  const special = [ANY, 'unassigned', 'assigned'].includes(v);
  const known = special || Boolean(agents?.some((a) => a.id === v));
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={v} onValueChange={onChange}>
        <SelectTrigger id={id} className="h-11"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>Anyone, or nobody</SelectItem>
          <SelectItem value="assigned">Any person</SelectItem>
          <SelectItem value="unassigned">Nobody (unassigned)</SelectItem>
          {(agents || []).map((a) => (<SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>))}
          {!known && <SelectItem value={v}>User {v.slice(0, 8)}</SelectItem>}
        </SelectContent>
      </Select>
      {failed && (
        <div className="space-y-1">
          <Input aria-label={`${label}: user id`} className="h-11 font-mono" value={special ? '' : v} onChange={(e) => onChange(e.target.value.trim() || ANY)} placeholder="Or enter a user id" />
          <p className="text-sm text-muted-foreground">The list of people could not be loaded.</p>
        </div>
      )}
    </div>
  );
};

const TierSelect: React.FC<{ id: string; label: string; value: any; onChange: (v: string) => void }> = ({ id, label, value, onChange }) => (
  <div className="space-y-1.5">
    <Label htmlFor={id}>{label}</Label>
    <Select value={value || ANY} onValueChange={onChange}>
      <SelectTrigger id={id} className="h-11"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY}>Any tier</SelectItem>
        {CUSTOMER_TIER_OPTIONS.map((o) => (<SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>))}
      </SelectContent>
    </Select>
  </div>
);

/** Settings of the comment, assignee, customer tier, SLA breach and escalation triggers. */
export const DomainTriggerFields: React.FC<{ id: string; config: Cfg; onChange: (next: Cfg) => void }> = ({ id, config, onChange }) => {
  const type = String(config.triggerType);
  const set = (patch: Cfg) => onChange({ ...config, ...patch });
  const filter = config.ticketFilter || {};
  const setFilter = (patch: Cfg) => onChange({ ...config, ticketFilter: { ...filter, ...patch } });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{DOMAIN_TRIGGER_HELP[type]}</p>

      {type === 'comment_added' && (
        <>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-vis`}>Comment type</Label>
            <Select value={config.commentVisibility || ANY} onValueChange={(v) => set({ commentVisibility: v })}>
              <SelectTrigger id={`${id}-vis`} className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Public replies and internal notes</SelectItem>
                <SelectItem value="public">Public replies only</SelectItem>
                <SelectItem value="internal">Internal notes only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-by`}>Written by</Label>
            <Select value={config.commentAuthor || ANY} onValueChange={(v) => set({ commentAuthor: v })}>
              <SelectTrigger id={`${id}-by`} className="h-11"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Anyone</SelectItem>
                <SelectItem value="requester">The requester</SelectItem>
                <SelectItem value="staff">Someone else (staff)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-text`}>Only when the comment contains (optional)</Label>
            <Input id={`${id}-text`} className="h-11" maxLength={200} value={config.containsText || ''} onChange={(e) => set({ containsText: e.target.value })} placeholder="refund, urgent, outage" />
          </div>
        </>
      )}

      {type === 'assignee_changed' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <AssigneeSelect id={`${id}-from`} label="Previous assignee" value={config.fromAssignee} onChange={(v) => set({ fromAssignee: v })} />
          <AssigneeSelect id={`${id}-to`} label="New assignee" value={config.toAssignee} onChange={(v) => set({ toAssignee: v })} />
        </div>
      )}

      {type === 'customer_tier_changed' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <TierSelect id={`${id}-fromtier`} label="Previous tier" value={config.fromTier} onChange={(v) => set({ fromTier: v })} />
          <TierSelect id={`${id}-totier`} label="New tier" value={config.toTier} onChange={(v) => set({ toTier: v })} />
        </div>
      )}

      {type === 'sla_breach' && (
        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">React to</legend>
          <p className="text-sm text-muted-foreground">Leave both unchecked to react to every breach.</p>
          <div className="flex flex-wrap gap-4">
            {SLA_BREACH_TYPE_OPTIONS.map((o) => (
              <div key={o.value} className="flex min-h-[44px] items-center gap-2">
                <Checkbox id={`${id}-br-${o.value}`} checked={(config.breachTypes || []).includes(o.value)} onCheckedChange={() => set({ breachTypes: toggle(config.breachTypes, o.value) })} />
                <Label htmlFor={`${id}-br-${o.value}`} className="cursor-pointer font-normal">{o.label}</Label>
              </div>
            ))}
          </div>
        </fieldset>
      )}

      <fieldset className="space-y-3 rounded-md border p-3">
        <legend className="px-1 text-sm font-medium">Only for these tickets (optional)</legend>
        <div className="space-y-1.5">
          <Label>Statuses</Label>
          <div className="flex flex-wrap gap-3">
            {STATUS_OPTIONS.map(([value, label]) => (
              <div key={value} className="flex min-h-[44px] items-center gap-2">
                <Checkbox id={`${id}-dst-${value}`} checked={(filter.statuses || []).includes(value)} onCheckedChange={() => setFilter({ statuses: toggle(filter.statuses, value) })} />
                <Label htmlFor={`${id}-dst-${value}`} className="cursor-pointer font-normal">{label}</Label>
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Priorities</Label>
          <div className="flex flex-wrap gap-3">
            {PRIORITY_OPTIONS.map(([value, label]) => (
              <div key={value} className="flex min-h-[44px] items-center gap-2">
                <Checkbox id={`${id}-dpr-${value}`} checked={(filter.priorities || []).includes(value)} onCheckedChange={() => setFilter({ priorities: toggle(filter.priorities, value) })} />
                <Label htmlFor={`${id}-dpr-${value}`} className="cursor-pointer font-normal">{label}</Label>
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label>Customer tiers</Label>
          <div className="flex flex-wrap gap-3">
            {CUSTOMER_TIER_OPTIONS.map((o) => (
              <div key={o.value} className="flex min-h-[44px] items-center gap-2">
                <Checkbox id={`${id}-dti-${o.value}`} checked={(filter.customerTiers || []).includes(o.value)} onCheckedChange={() => setFilter({ customerTiers: toggle(filter.customerTiers, o.value) })} />
                <Label htmlFor={`${id}-dti-${o.value}`} className="cursor-pointer font-normal">{o.label}</Label>
              </div>
            ))}
          </div>
        </div>
        <div className="flex min-h-[44px] items-center gap-2">
          <Checkbox id={`${id}-dun`} checked={filter.unassigned === true} onCheckedChange={(c) => setFilter({ unassigned: c === true })} />
          <Label htmlFor={`${id}-dun`} className="cursor-pointer font-normal">Only unassigned tickets</Label>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-dcat`}>Category</Label>
          <Input id={`${id}-dcat`} className="h-11" maxLength={100} value={filter.category || ''} onChange={(e) => setFilter({ category: e.target.value })} placeholder="Any category" />
        </div>
      </fieldset>
    </div>
  );
};

/** One line for the node card. */
export function describeDomainTrigger(c: Cfg): string {
  const names = (id: unknown) => ({ unassigned: 'nobody', assigned: 'a person' } as Record<string, string>)[String(id)] || 'a specific person';
  switch (c.triggerType) {
    case 'comment_added': {
      const parts = [c.commentVisibility === 'internal' ? 'Internal notes' : c.commentVisibility === 'public' ? 'Public replies' : 'Any comment'];
      if (c.commentAuthor === 'requester') parts.push('by the requester');
      if (c.containsText) parts.push(`containing "${String(c.containsText).slice(0, 20)}"`);
      return parts.join(' ');
    }
    case 'assignee_changed': return c.toAssignee && c.toAssignee !== 'any' ? `Assigned to ${names(c.toAssignee)}` : 'Any assignment change';
    case 'customer_tier_changed': return c.toTier && c.toTier !== 'any' ? `Changed to ${c.toTier}` : 'Any tier change';
    case 'sla_breach': return (c.breachTypes || []).length === 1 ? (c.breachTypes[0] === 'first_response' ? 'First response missed' : 'Resolution missed') : 'Any missed SLA target';
    case 'escalation_due': return 'Escalation time reached';
    default: return '';
  }
}
