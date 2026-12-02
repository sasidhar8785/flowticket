import React, { useCallback, useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import LoadingScreen from '@/components/ui/LoadingScreen';
import { McpConsentView } from '@/components/settings/integrations/mcp/McpConsentView';
import { getConsent, isSafeRedirect, requestIdFrom, sendDecision, type ConsentDetails } from '@/components/settings/integrations/mcp/mcpOAuthApi';
import { getErrorMessage } from '@/lib/form-errors';

/**
 * /connect-assistant?request=...: the consent step of "sign in with FlowTicket" for AI assistants (OAuth, see
 * docs/guides/MCP_SERVER.md). /oauth/authorize (served by the MCP server) sends the browser here. The person is signed in with
 * their normal FlowTicket session (sign-in, SSO and two-step verification all happen on /login first); this page only asks
 * "allow this app?" and sends the answer, together with an anti-forgery value, to the server, which answers with the address
 * to return to (always the one the app registered).
 */
const Shell = ({ children }: { children: React.ReactNode }) => (
  <main className="flex min-h-screen items-start justify-center bg-background px-4 py-8 sm:items-center sm:py-12">
    <div className="w-full max-w-lg">{children}</div>
  </main>
);

const Problem = ({ title, text, action }: { title: string; text: string; action?: React.ReactNode }) => (
  <Card>
    <CardContent className="space-y-4 p-6">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
        <div className="space-y-1" role="alert">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-muted-foreground">{text}</p>
        </div>
      </div>
      {action}
    </CardContent>
  </Card>
);

export const ConnectAssistant = () => {
  const { search } = useLocation();
  const requestId = requestIdFrom(search);
  const [details, setDetails] = useState<ConsentDetails | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [returningTo, setReturningTo] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Connect an assistant | FlowTicket';
    if (!requestId) return undefined;
    let ignore = false;
    getConsent(requestId)
      .then((d) => { if (!ignore) setDetails(d); })
      .catch((e) => { if (!ignore) setLoadError(getErrorMessage(e, 'The request could not be loaded.')); });
    return () => { ignore = true; };
  }, [requestId]);

  const decide = useCallback(async (decision: 'approve' | 'deny', scopes?: string[]) => {
    if (!details) return;
    setBusy(decision);
    setError(null);
    try {
      const result = await sendDecision(requestId, { csrf: details.csrf, decision, scopes });
      if (!isSafeRedirect(result.redirect)) throw new Error('FlowTicket received an unexpected return address and stopped.');
      setReturningTo(details.client.redirectHost);
      window.location.assign(result.redirect);
    } catch (e) {
      setBusy(null);
      setError(getErrorMessage(e, 'Something went wrong. Try again.'));
    }
  }, [details, requestId]);

  if (!requestId) {
    return <Shell><Problem title="This link is not complete" text="Go back to the assistant and start the connection again. It will bring you here with a new request." /></Shell>;
  }
  if (loadError) {
    return (
      <Shell>
        <Problem
          title="We can't continue with this request"
          text={loadError}
          action={<Button variant="outline" className="min-h-11" onClick={() => window.location.assign('/')}>Go to FlowTicket</Button>}
        />
      </Shell>
    );
  }
  if (returningTo) {
    return (
      <Shell>
        <Card>
          <CardContent className="flex items-start gap-3 p-6" role="status">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <div className="space-y-1">
              <h1 className="text-lg font-semibold">Returning to {returningTo}</h1>
              <p className="text-sm text-muted-foreground">If nothing happens, you can close this window and go back to the app.</p>
            </div>
          </CardContent>
        </Card>
      </Shell>
    );
  }
  if (!details) {
    return (
      <Shell>
        <Card aria-busy="true" aria-label="Loading the request">
          <CardContent className="space-y-4 p-6">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-32 w-full" />
            <span className="sr-only"><Loader2 className="h-4 w-4 animate-spin" /> Loading</span>
          </CardContent>
        </Card>
      </Shell>
    );
  }
  return (
    <Shell>
      <McpConsentView details={details} busy={busy} error={error} onApprove={(scopes) => decide('approve', scopes)} onDeny={() => decide('deny')} />
    </Shell>
  );
};

/**
 * The route: signed-in people see the consent step; everyone else goes through the normal sign-in page first and comes back
 * (/login?next=... keeps the request, also across SSO round trips).
 */
export const ConnectAssistantRoute = () => {
  const { user, loading } = useAuth();
  const { pathname, search } = useLocation();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(`${pathname}${search}`)}`} replace />;
  return <ConnectAssistant />;
};

export default ConnectAssistantRoute;
