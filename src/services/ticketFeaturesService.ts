// API client for ticket links + merge, canned responses and CSAT (ticket-service, through the gateway).
import { apiClient, API_BASE_URL } from '@/lib/api-client';

// ---------------------------------------------------------------- ticket links and merge
export type LinkRelation = 'related' | 'duplicate_of' | 'has_duplicate' | 'parent' | 'child';
/** Relation as returned by the API: the above plus the two merge relations (read-only). */
export type TicketLinkRelation = LinkRelation | 'merged_into' | 'merged_from';

export interface LinkedTicket {
  id: string;
  title: string;
  status: string;
  priority: string;
}

export interface TicketLink {
  id: string;
  relation: TicketLinkRelation;
  removable: boolean;
  createdAt: string;
  ticket: LinkedTicket;
}

export interface MergeResult {
  sourceTicketId: string;
  targetTicketId: string;
  commentsMoved: number;
  attachmentsMoved: number;
}

const json = (body: unknown): RequestInit => ({ body: JSON.stringify(body) });
const seg = (value: string) => encodeURIComponent(value);

export const ticketLinksApi = {
  list: (ticketId: string) => apiClient.request<TicketLink[]>(`/api/tickets/${seg(ticketId)}/links`),
  add: (ticketId: string, targetTicketId: string, relation: LinkRelation) =>
    apiClient.request<{ id: string }>(`/api/tickets/${seg(ticketId)}/links`, { method: 'POST', ...json({ targetTicketId, relation }) }),
  remove: (ticketId: string, linkId: string) =>
    apiClient.request(`/api/tickets/${seg(ticketId)}/links/${seg(linkId)}`, { method: 'DELETE' }),
  merge: (sourceTicketId: string, targetTicketId: string) =>
    apiClient.request<MergeResult>(`/api/tickets/${seg(sourceTicketId)}/merge`, { method: 'POST', ...json({ targetTicketId }) }),
};

// ---------------------------------------------------------------- canned responses
export interface CannedResponse {
  id: string;
  title: string;
  body: string;
  scope: 'shared' | 'personal';
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
  canManage: boolean;
  /** Only on create / update: placeholders in the body that are not supported. */
  unknownPlaceholders?: string[];
}

export interface CannedPlaceholder {
  key: string;
  description: string;
}

export interface CannedResponseInput {
  title: string;
  body: string;
  scope?: 'shared' | 'personal';
}

export const cannedResponsesApi = {
  list: () => apiClient.request<CannedResponse[]>('/api/canned-responses'),
  placeholders: () => apiClient.request<CannedPlaceholder[]>('/api/canned-responses/placeholders'),
  create: (input: CannedResponseInput) =>
    apiClient.request<CannedResponse>('/api/canned-responses', { method: 'POST', ...json(input) }),
  update: (id: string, input: Pick<CannedResponseInput, 'title' | 'body'>) =>
    apiClient.request<CannedResponse>(`/api/canned-responses/${seg(id)}`, { method: 'PUT', ...json(input) }),
  remove: (id: string) => apiClient.request(`/api/canned-responses/${seg(id)}`, { method: 'DELETE' }),
  /** The response text with {{placeholders}} filled in for this ticket and the current agent. */
  render: async (id: string, ticketId: string) =>
    (await apiClient.request<{ text: string }>(`/api/canned-responses/${seg(id)}/render`, { method: 'POST', ...json({ ticketId }) })).text,
};

// ---------------------------------------------------------------- CSAT
export type CsatRating = 'good' | 'neutral' | 'bad';

export const CSAT_LABELS: Record<CsatRating, string> = { good: 'Good', neutral: 'Okay', bad: 'Bad' };
export const CSAT_COMMENT_MAX = 2000;

export interface TicketCsat {
  /** The ticket is resolved or closed (and not merged), so it can be rated. */
  eligible: boolean;
  /** The current user is the requester and may rate it. */
  canRate: boolean;
  rating: null | {
    rating: CsatRating;
    comment: string | null;
    channel: 'email_link' | 'app';
    createdAt: string;
    updatedAt: string;
    respondent: string | null;
  };
}

export interface CsatSummary {
  days: number;
  total: number;
  good: number;
  neutral: number;
  bad: number;
  /** Share of good ratings among all ratings, or null when there are none. */
  csatPercent: number | null;
  recent: Array<{ ticketId: string; ticketTitle: string; rating: CsatRating; comment: string; createdAt: string }>;
}

export interface CsatRequest {
  ticketId: string;
  ticketTitle: string;
  eligible: boolean;
  alreadyRated: boolean;
  rating: CsatRating | null;
}

/** Error from the public feedback endpoints, with the machine-readable code the server sends. */
export class CsatLinkError extends Error {
  constructor(message: string, public code?: string, public status?: number) {
    super(message);
    this.name = 'CsatLinkError';
  }
}

async function publicCsat<T>(path: string, init?: RequestInit): Promise<T> {
  // The signed token is the credential: no session, no tenant header.
  const response = await fetch(`${API_BASE_URL}/api/csat/${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json' },
  });
  let body: { data?: T; error?: string; code?: string } | null = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    throw new CsatLinkError(body?.error || 'Something went wrong. Please try again.', body?.code, response.status);
  }
  return body?.data as T;
}

export const csatApi = {
  forTicket: (ticketId: string) => apiClient.request<TicketCsat>(`/api/tickets/${seg(ticketId)}/csat`),
  rateTicket: (ticketId: string, rating: CsatRating, comment?: string) =>
    apiClient.request(`/api/tickets/${seg(ticketId)}/csat`, { method: 'POST', ...json({ rating, comment: comment || undefined }) }),
  summary: (days: number) => apiClient.request<CsatSummary>(`/api/csat/summary?days=${days}`),
  // public, signed link
  getRequest: (token: string) => publicCsat<CsatRequest>(`respond?token=${encodeURIComponent(token)}`),
  submit: (token: string, rating: CsatRating, comment?: string) =>
    publicCsat<{ ticketId: string; rating: CsatRating }>('respond', {
      method: 'POST',
      body: JSON.stringify({ token, rating, comment: comment || undefined }),
    }),
};
