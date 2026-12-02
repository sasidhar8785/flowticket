import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { ArrowRight, Bot, Info, Loader2, Send, Sparkles } from 'lucide-react';
import {
  aiService,
  suggestionRoute,
  type AiConfig,
  type AssistantReply,
  type AssistantSuggestion,
  type WorkflowTemplate,
} from '@/services/aiService';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  suggestions?: AssistantSuggestion[];
  followUps?: string[];
  templates?: WorkflowTemplate[];
  failed?: string;
}

interface AIAssistantProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const STARTERS = [
  'How do I create a ticket?',
  'Help me set up an automation',
  'How do I connect Slack or a webhook?',
  'How do custom fields work?',
];

let messageCounter = 0;
const nextId = () => `m${Date.now()}-${messageCounter++}`;

export const AIAssistant: React.FC<AIAssistantProps> = ({ open, onOpenChange }) => {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [config, setConfig] = useState<AiConfig | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // Which model (if any) is behind the AI features, so the panel can say whether answers are rule-based.
  useEffect(() => {
    if (!open || config) return;
    let cancelled = false;
    aiService.getConfig().then((c) => { if (!cancelled) setConfig(c); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [open, config]);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, sending]);

  const pageContext = useCallback(() => {
    const ticket = /^\/tickets\/([^/]+)$/.exec(pathname);
    return { page: pathname, ...(ticket && ticket[1] !== 'new' ? { ticketId: ticket[1] } : {}) };
  }, [pathname]);

  const send = useCallback(async (text: string) => {
    const content = text.trim();
    if (!content || sending) return;
    setMessages((prev) => [...prev, { id: nextId(), role: 'user', content }]);
    setInput('');
    setSending(true);
    try {
      const reply: AssistantReply = await aiService.chat(content, pageContext());
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          content: reply.response,
          suggestions: reply.suggestions,
          followUps: reply.followUpQuestions,
        },
      ]);
    } catch (error) {
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          content: "I couldn't reach the assistant just now.",
          failed: content,
        },
      ]);
    } finally {
      setSending(false);
    }
  }, [sending, pageContext]);

  const retry = (failed: string) => {
    setMessages((prev) => prev.filter((m) => m.failed !== failed).slice(0, -1));
    void send(failed);
  };

  const showTemplates = async () => {
    setSending(true);
    try {
      const templates = await aiService.getTemplates();
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: 'assistant',
          content: templates.length > 0
            ? 'These workflow templates are a good starting point. Open Workflows to build one.'
            : 'There are no workflow templates available right now.',
          templates,
        },
      ]);
    } catch {
      setMessages((prev) => [...prev, { id: nextId(), role: 'assistant', content: "I couldn't load the workflow templates." }]);
    } finally {
      setSending(false);
    }
  };

  const followSuggestion = (s: AssistantSuggestion) => {
    if (s.action === 'show_templates') {
      void showTemplates();
      return;
    }
    const route = suggestionRoute(s);
    if (route) {
      onOpenChange(false);
      navigate(route);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send(input);
    }
  };

  const ruleBased = config ? config.mode === 'rule-based' : false;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="space-y-1 border-b px-5 py-4 pr-12 text-left">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Bot className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <SheetTitle className="text-lg">AI assistant</SheetTitle>
              <SheetDescription>Help with tickets, workflows and settings</SheetDescription>
            </div>
          </div>
          {config && (
            <Badge variant="outline" className="mt-2 w-fit gap-1 font-normal">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              {config.mode === 'ai' && config.providers.llm.model
                ? `AI model: ${config.providers.llm.model}`
                : 'Rule-based mode'}
            </Badge>
          )}
        </SheetHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4" role="log" aria-live="polite" aria-label="Conversation">
          {ruleBased && (
            <div className="flex gap-2 rounded-lg border bg-muted/50 p-3 text-sm text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p>
                No AI model is connected yet, so I answer from FlowTicket's built-in help. An administrator can turn on
                AI-written answers by adding a model key to the server settings.
              </p>
            </div>
          )}

          {messages.length === 0 && (
            <div className="space-y-3">
              <p className="text-sm">Hi, I can explain how things work in FlowTicket and point you to the right page. What do you need?</p>
              <div className="flex flex-wrap gap-2">
                {STARTERS.map((starter) => (
                  <Button key={starter} variant="outline" size="sm" className="min-h-[44px] whitespace-normal text-left" onClick={() => void send(starter)}>
                    {starter}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div
                className={
                  m.role === 'user'
                    ? 'max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2 text-sm text-primary-foreground'
                    : 'max-w-[92%] space-y-3 rounded-2xl rounded-bl-md bg-muted px-4 py-3 text-sm'
                }
              >
                <p className="whitespace-pre-wrap">{m.content}</p>

                {m.failed && (
                  <Button variant="outline" size="sm" className="min-h-[44px]" onClick={() => retry(m.failed!)}>
                    Try again
                  </Button>
                )}

                {m.templates && m.templates.length > 0 && (
                  <ul className="space-y-2">
                    {m.templates.map((t) => (
                      <li key={t.id} className="rounded-lg border bg-background p-3">
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-medium">{t.name}</span>
                          {t.complexity && <Badge variant="secondary">{t.complexity}</Badge>}
                        </div>
                        <p className="mt-1 text-muted-foreground">{t.description}</p>
                      </li>
                    ))}
                  </ul>
                )}

                {m.suggestions && m.suggestions.length > 0 && (
                  <div className="flex flex-col gap-2">
                    {m.suggestions
                      .filter((s) => s.action === 'show_templates' || suggestionRoute(s))
                      .map((s, i) => (
                        <Button key={`${s.title}-${i}`} variant="secondary" className="min-h-[44px] justify-between" onClick={() => followSuggestion(s)}>
                          <span className="truncate">{s.title}</span>
                          <ArrowRight className="ml-2 h-4 w-4 shrink-0" aria-hidden="true" />
                        </Button>
                      ))}
                  </div>
                )}

                {m.followUps && m.followUps.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {m.followUps.map((q) => (
                      <Button key={q} variant="outline" size="sm" className="min-h-[44px] whitespace-normal text-left" onClick={() => void send(q)}>
                        {q}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}

          {sending && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Thinking…
            </div>
          )}
          <div ref={endRef} />
        </div>

        <div className="border-t px-5 py-4">
          <div className="flex items-end gap-2">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Ask about tickets, workflows, settings…"
              aria-label="Message the assistant"
              className="min-h-[44px] resize-none"
              rows={1}
              disabled={sending}
            />
            <Button onClick={() => void send(input)} disabled={!input.trim() || sending} size="icon" className="h-11 w-11 shrink-0" aria-label="Send message">
              <Send className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">Press Return to send, Shift+Return for a new line.</p>
        </div>
      </SheetContent>
    </Sheet>
  );
};

export default AIAssistant;
