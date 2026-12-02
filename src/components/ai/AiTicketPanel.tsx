import React, { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Link } from 'react-router';
import { Info, Loader2, Sparkles } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { isTenantAdmin } from '@/lib/permissions';
import { aiService, type ReplySuggestions, type TicketClassification, type TicketSummary } from '@/services/aiService';
import { AI_REPLY_DRAFT_EVENT, OPEN_ASSISTANT_EVENT, type AiReplyDraftDetail } from '@/lib/assistant-events';
import { useToast } from '@/hooks/use-toast';

interface AiTicketPanelProps {
  ticket: { id: string; title: string; description?: string | null };
}

type Busy = 'summary' | 'reply' | 'classify' | null;

const errorText = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.');

/**
 * Summarise, draft a reply and classify, for staff on the ticket page. Wired to ai-enhanced-service; without a language
 * model on the server it runs in rule-based mode and says so.
 */
export function AiTicketPanel({ ticket }: AiTicketPanelProps) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [busy, setBusy] = useState<Busy>(null);
  const [summary, setSummary] = useState<TicketSummary | null>(null);
  const [replies, setReplies] = useState<ReplySuggestions | null>(null);
  const [classification, setClassification] = useState<TicketClassification | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (kind: Exclude<Busy, null>) => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'summary') setSummary(await aiService.summarizeTicket(ticket.id));
      if (kind === 'reply') setReplies(await aiService.suggestReplies(ticket.id));
      if (kind === 'classify') setClassification(await aiService.classifyTicket(ticket.title, ticket.description || ticket.title));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const applyReply = (text: string) => {
    const detail: AiReplyDraftDetail = { ticketId: ticket.id, text };
    window.dispatchEvent(new CustomEvent(AI_REPLY_DRAFT_EVENT, { detail }));
    toast({ title: 'Draft added to the reply box', description: 'Review and edit it before you send.' });
  };

  const ruleBased = [summary?.mode, replies?.mode].includes('rule-based');
  // why rules answered although a model is set up (hourly limit, monthly cap, provider error)
  const fallbackNote = summary?.note || replies?.note || null;

  return (
    <Card className="border-border">
      <CardHeader className="bg-muted/50 border-b border-border">
        <CardTitle className="flex items-center gap-2 text-lg text-foreground">
          <Sparkles className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          AI help
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-6">
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={() => run('summary')} disabled={busy !== null}>
            {busy === 'summary' && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Summarize
          </Button>
          <Button variant="outline" className="min-h-[44px]" onClick={() => run('reply')} disabled={busy !== null}>
            {busy === 'reply' && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Suggest a reply
          </Button>
          <Button variant="outline" className="min-h-[44px]" onClick={() => run('classify')} disabled={busy !== null}>
            {busy === 'classify' && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Suggest category
          </Button>
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        {summary && (
          <section aria-label="Summary" className="space-y-2">
            <h3 className="text-sm font-medium">Summary</h3>
            <p className="text-sm">{summary.summary}</p>
            {summary.key_points.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {summary.key_points.map((point) => <li key={point}>{point}</li>)}
              </ul>
            )}
          </section>
        )}

        {replies && (
          <section aria-label="Suggested replies" className="space-y-3">
            <h3 className="text-sm font-medium">Suggested replies</h3>
            <ul className="space-y-2">
              {replies.reply_suggestions.map((r) => (
                <li key={r.id} className="space-y-2 rounded-lg border bg-background p-3">
                  <p className="text-sm">{r.text}</p>
                  <Button size="sm" variant="secondary" className="min-h-[44px]" onClick={() => applyReply(r.text)}>Use this reply</Button>
                </li>
              ))}
            </ul>
            {replies.knowledge_base_matches.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Related articles: {replies.knowledge_base_matches.map((a) => a.title).join(', ')}
              </p>
            )}
          </section>
        )}

        {classification && (
          <section aria-label="Suggested category" className="space-y-2">
            <h3 className="text-sm font-medium">Suggested category</h3>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary">{classification.predicted_category}</Badge>
              <span className="text-muted-foreground">{Math.round(classification.confidence * 100)}% confident</span>
              <span className="text-muted-foreground">Suggested priority: {classification.priority_suggestion}</span>
            </div>
            {classification.alternative_categories.length > 0 && (
              <p className="text-xs text-muted-foreground">Other options: {classification.alternative_categories.join(', ')}</p>
            )}
          </section>
        )}

        {ruleBased && (
          <p className="flex gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {fallbackNote ?? 'No AI model is connected, so these come from rules and your ticket data.'}{' '}
              {isTenantAdmin(user?.role)
                ? <Link to="/settings/ai" className="underline underline-offset-2">Open AI settings</Link>
                : 'An administrator can connect a model in Settings.'}
            </span>
          </p>
        )}

        <Button variant="ghost" className="min-h-[44px] px-2 text-sm" onClick={() => window.dispatchEvent(new Event(OPEN_ASSISTANT_EVENT))}>
          Ask the assistant a question
        </Button>
      </CardContent>
    </Card>
  );
}

export default AiTicketPanel;
