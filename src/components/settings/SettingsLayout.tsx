import React, { useEffect } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

interface SettingsLayoutProps {
  title: string;
  description?: string;
  /** Primary actions that sit next to the title (for example "New template"). */
  actions?: React.ReactNode;
  /** Page width: forms read best narrow, tables and editors need more room. */
  width?: 'narrow' | 'wide';
  children: React.ReactNode;
}

/**
 * Shared frame of the organization settings pages: the page title and a short explanation (the breadcrumb in the
 * app layout leads back to the Settings hub). The pages themselves own their loading, empty and error states (see SettingsLoading / SettingsError).
 */
export const SettingsLayout: React.FC<SettingsLayoutProps> = ({ title, description, actions, width = 'narrow', children }) => {
  useEffect(() => {
    document.title = `${title} | FlowTicket`;
  }, [title]);

  return (
    <div className={`space-y-6 py-2 ${width === 'wide' ? 'page-wide' : 'page-form'}`}>
      <div className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
            {description && <p className="text-muted-foreground">{description}</p>}
          </div>
          {actions}
        </div>
      </div>
      {children}
    </div>
  );
};

export const SettingsLoading: React.FC<{ label?: string }> = ({ label = 'Loading…' }) => (
  <p role="status" className="flex items-center gap-2 py-10 text-muted-foreground">
    <Loader2 className="h-5 w-5 animate-spin" aria-hidden={true} />
    {label}
  </p>
);

export const SettingsError: React.FC<{ message: string; onRetry?: () => void }> = ({ message, onRetry }) => (
  <Card>
    <CardContent className="flex flex-wrap items-center justify-between gap-3 p-6">
      <p role="alert" className="flex items-center gap-2 text-destructive">
        <AlertCircle className="h-5 w-5 shrink-0" aria-hidden={true} />
        {message}
      </p>
      {onRetry && (
        <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>
          Try again
        </Button>
      )}
    </CardContent>
  </Card>
);
