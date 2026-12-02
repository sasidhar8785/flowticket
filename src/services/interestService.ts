import { apiClient } from '@/lib/api-client';

export type TeamSize = 'just-me' | '2-10' | '11-50' | '51-200' | '200+';
export type Deployment = 'self-host' | 'hosted' | 'evaluating';

export interface InterestInput {
  name: string;
  email: string;
  company?: string;
  roleTitle?: string;
  teamSize?: TeamSize;
  deployment?: Deployment;
  message?: string;
  source?: string;
  consent: boolean;
  /** Hidden honeypot field: stays empty for people. */
  website?: string;
}

export interface InterestRow {
  id: string;
  email: string;
  name: string;
  company: string | null;
  roleTitle: string | null;
  teamSize: TeamSize | null;
  deployment: Deployment | null;
  message: string | null;
  source: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InterestOverview {
  total: number;
  lastSevenDays: number;
  byDeployment: Record<string, number>;
  byTeamSize: Record<string, number>;
  signups: InterestRow[];
}

export const TEAM_SIZE_LABELS: Record<TeamSize, string> = {
  'just-me': 'Just me',
  '2-10': '2 to 10 people',
  '11-50': '11 to 50 people',
  '51-200': '51 to 200 people',
  '200+': 'More than 200',
};

export const DEPLOYMENT_LABELS: Record<Deployment, string> = {
  'self-host': 'I will host it myself',
  hosted: 'I would like it hosted for me',
  evaluating: 'Just looking for now',
};

export const interestService = {
  /**
   * Public: sends the visitor's details. Uses plain fetch on purpose: a visitor has no session, and the shared client
   * would redirect to /login if a stale token were still stored.
   */
  async submit(input: InterestInput): Promise<void> {
    let response: Response;
    try {
      response = await fetch(`${apiClient.getBaseUrl()}/api/interest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
    } catch {
      throw new Error('We could not reach the server. Check your connection and try again.');
    }
    if (response.ok) return;
    let message = 'Something went wrong. Please try again.';
    try {
      const body = await response.json();
      if (typeof body?.error === 'string') message = body.error;
    } catch {
      /* keep the generic message */
    }
    throw new Error(message);
  },
  /** Platform administrators. */
  list: () => apiClient.get<InterestOverview>('/api/tenant/admin/interest'),
  remove: (id: string) => apiClient.delete(`/api/tenant/admin/interest/${id}`),
};
