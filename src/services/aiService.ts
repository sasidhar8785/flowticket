/**
 * AI features of the help desk.
 *
 * - /api/ai/*         ai-enhanced-service: ticket summary, reply drafts, categorisation, sentiment. Uses the configured
 *                     language model (ANTHROPIC_API_KEY / OPENAI_API_KEY on the server); without one it answers in
 *                     rule-based mode and says so (`mode: 'rule-based'`).
 * - /api/assistant/*  ai-assistant: the in-app help assistant (rule-based over the built-in product knowledge).
 */
import { apiClient } from '@/lib/api-client';

export type AiMode = 'ai' | 'rule-based';

export interface AiConfig {
  mode: AiMode;
  /** Which key answers: the organization's own, the server's shared key or the built-in rules. */
  source?: 'tenant' | 'shared' | 'rules';
  source_label?: string;
  providers: { llm: { configured: boolean; provider: string | null; model: string | null } };
}

export interface AssistantSuggestion {
  type?: string;
  title: string;
  description?: string;
  action?: 'navigate' | 'start_tour' | 'show_templates' | 'open_docs' | 'quick_action' | string;
  data?: Record<string, any>;
}

export interface AssistantReply {
  response: string;
  suggestions?: AssistantSuggestion[];
  followUpQuestions?: string[];
  source?: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  useCase?: string;
  complexity?: string;
}

export interface ReplySuggestion {
  id: number;
  text: string;
  confidence: number;
  type: 'template' | 'ai-generated' | string;
}

export interface ReplySuggestions {
  ticket_id: string;
  reply_suggestions: ReplySuggestion[];
  knowledge_base_matches: Array<{ id: string; title: string; excerpt?: string }>;
  mode: AiMode;
  provider: string | null;
  model: string | null;
  /** Set when the rule-based path answered although AI is set up (limit reached, provider error). */
  fallback_reason?: string;
  note?: string;
}

export interface TicketSummary {
  ticket_id: string;
  summary: string;
  key_points: string[];
  comment_count: number;
  mode: AiMode;
  provider: string | null;
  fallback_reason?: string;
  note?: string;
}

export interface TicketClassification {
  predicted_category: string;
  confidence: number;
  alternative_categories: string[];
  suggested_tags: string[];
  priority_suggestion: string;
}

export interface SentimentResult {
  sentiment: 'positive' | 'negative' | 'neutral';
  score: number;
  confidence: number;
}

export const aiService = {
  getConfig: () => apiClient.get<AiConfig>('/api/ai/config'),

  chat: (message: string, context: Record<string, unknown> = {}) =>
    apiClient.post<AssistantReply>('/api/assistant/chat', { message, context }),

  getTemplates: async (): Promise<WorkflowTemplate[]> => {
    const res = await apiClient.get<WorkflowTemplate[] | { data: WorkflowTemplate[] }>('/api/assistant/templates');
    return Array.isArray(res) ? res : (res?.data ?? []);
  },

  getPageHelp: (context: Record<string, unknown>) =>
    apiClient.post<{ title: string; tips: string[] }>('/api/assistant/help', { context }),

  suggestReplies: (ticketId: string) => apiClient.post<ReplySuggestions>('/api/ai/suggest-reply', { ticket_id: ticketId }),

  summarizeTicket: (ticketId: string) => apiClient.post<TicketSummary>('/api/ai/summarize-ticket', { ticket_id: ticketId }),

  classifyTicket: (title: string, description: string) =>
    apiClient.post<TicketClassification>('/api/ai/categorize-ticket', { title, description }),

  analyzeSentiment: (text: string) => apiClient.post<SentimentResult>('/api/ai/analyze-sentiment', { text }),
};

/** Where an assistant suggestion leads to inside the app (null = nothing to open). */
export function suggestionRoute(s: AssistantSuggestion): string | null {
  const url = typeof s.data?.url === 'string' ? s.data.url : null;
  if (s.action === 'navigate' && url) return url;
  if (s.action === 'open_docs') return '/knowledge-base';
  if (s.action === 'start_tour') {
    const feature = String(s.data?.feature ?? s.data?.tour ?? '');
    if (feature === 'workflows') return '/workflows';
    if (feature === 'tickets') return '/tickets';
    if (feature === 'integrations') return '/settings/integrations';
    if (feature === 'customFields') return '/settings/custom-fields';
    return '/dashboard';
  }
  return null;
}
