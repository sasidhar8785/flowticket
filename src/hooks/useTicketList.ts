import { useEffect } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { TicketService, type TicketFilters, type TicketResponse } from '@/services/ticketService';
import { useAuth } from '@/contexts/AuthContext';
import webSocketService from '@/services/webSocketService';

export const TICKET_LIST_KEY = 'ticket-list';

/**
 * One page of the ticket list from the server (filter / sort / page are query parameters). The previous page stays on
 * screen while the next one loads, a page seen a moment ago comes back instantly (back button), and a live ticket
 * event from a teammate refreshes the page in place.
 */
export function useTicketList(params: TicketFilters, enabled = true) {
  const { user, tenantId } = useAuth();
  const queryClient = useQueryClient();
  const scope = `${tenantId ?? ''}:${user?.id ?? ''}`;

  const query = useQuery<TicketResponse>({
    queryKey: [TICKET_LIST_KEY, scope, params],
    queryFn: () => TicketService.getTickets(params),
    enabled: enabled && Boolean(user),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { void queryClient.invalidateQueries({ queryKey: [TICKET_LIST_KEY] }); }, 400);
    };
    const events = ['ticket_updated', 'ticket_created', 'ticket_deleted', 'comment_added'] as const;
    events.forEach((name) => webSocketService.on(name, refresh));
    return () => {
      clearTimeout(timer);
      events.forEach((name) => webSocketService.off(name, refresh));
    };
  }, [queryClient]);

  return query;
}

/** Categories in use (for the category filter); changes rarely. */
export function useTicketCategories(enabled = true) {
  const { user, tenantId } = useAuth();
  return useQuery<string[]>({
    queryKey: ['ticket-categories', tenantId ?? '', user?.id ?? ''],
    queryFn: async () => (await TicketService.getTickets({ page: 1, limit: 1, include: 'categories' })).categories ?? [],
    enabled: enabled && Boolean(user),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}
