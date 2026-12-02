import React, { useState } from 'react';
import { ChevronDown, Play } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { apiClient } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/form-errors';

interface Endpoint {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  title: string;
  description: string;
  access: 'Any signed-in user' | 'Agents and admins' | 'Admins';
  /** Query string / body of the example request. */
  example: { query?: string; body?: unknown; response: unknown };
  /** GET requests can be run against the live API. */
  tryIt?: string;
}

// Mirrors backend-ex/microservices/configuration-service/server.js and the role table in shared/service-permissions.cjs.
const ENDPOINTS: Endpoint[] = [
  {
    method: 'GET',
    path: '/api/configurations/status-workflow',
    title: 'Get the status workflow',
    description: 'Resolves the workflow with inheritance: category, then organization, then the platform default. Add ?category= to resolve for a ticket category.',
    access: 'Any signed-in user',
    tryIt: '/api/configurations/status-workflow',
    example: {
      query: '?category=Technical',
      response: {
        success: true,
        source: 'tenant',
        data: { name: 'Default Status Workflow', defaultState: 'open', states: [{ id: 'open', name: 'Open', color: '#ef4444', type: 'open' }], transitions: [{ id: 't1', from: 'open', to: 'in_progress', name: 'Start work', allowedRoles: ['agent', 'tenant_admin'] }] },
      },
    },
  },
  {
    method: 'GET',
    path: '/api/configurations/priority-levels',
    title: 'Get the priority levels',
    description: 'Priority levels with their SLA hours, resolved the same way as the status workflow.',
    access: 'Any signed-in user',
    tryIt: '/api/configurations/priority-levels',
    example: {
      query: '?category=Billing',
      response: { success: true, source: 'global', data: [{ id: 'low', name: 'Low', level: 1, color: '#10b981', slaHours: 72 }] },
    },
  },
  {
    method: 'GET',
    path: '/api/configurations/custom-field-sections',
    title: 'Get the custom field sections',
    description: 'Form sections used to group custom fields for a ticket category.',
    access: 'Any signed-in user',
    tryIt: '/api/configurations/custom-field-sections',
    example: { query: '?category=Technical', response: { success: true, source: 'global', data: [] } },
  },
  {
    method: 'POST',
    path: '/api/configurations/validate-status-transition',
    title: 'Validate a status transition',
    description: 'Checks whether the caller role may move a ticket from one status to another and whether a comment is required.',
    access: 'Agents and admins',
    example: {
      body: { fromStatus: 'open', toStatus: 'in_progress', category: 'Technical' },
      response: { success: true, data: { isValid: true, requiresComment: false } },
    },
  },
  {
    method: 'GET',
    path: '/api/configurations/:configType/:configKey',
    title: 'Get one configuration value',
    description: 'Reads a single configuration (for example status_workflow / default) and reports where the value comes from.',
    access: 'Any signed-in user',
    tryIt: '/api/configurations/status_workflow/default',
    example: { query: '?category=Technical', response: { success: true, data: { value: {}, source: 'tenant' } } },
  },
  {
    method: 'PUT',
    path: '/api/configurations/tenant/:configType/:configKey',
    title: 'Update the organization configuration',
    description: 'Creates or replaces the organization-level value of a configuration. Used by the Admin configuration tab.',
    access: 'Admins',
    example: {
      body: { configValue: { name: 'Support workflow', defaultState: 'open', states: [], transitions: [] } },
      response: { success: true, message: 'Tenant configuration updated successfully' },
    },
  },
  {
    method: 'DELETE',
    path: '/api/configurations/tenant/:configType/:configKey',
    title: 'Reset to the platform default',
    description: 'Removes the organization-level override so the platform default applies again.',
    access: 'Admins',
    example: { response: { success: true, message: 'Reset to the default.' } },
  },
];

const methodStyle: Record<Endpoint['method'], string> = {
  GET: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200',
  POST: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200',
  PUT: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  DELETE: 'bg-rose-100 text-rose-900 dark:bg-rose-950 dark:text-rose-200',
};

const EndpointRow: React.FC<{ endpoint: Endpoint }> = ({ endpoint }) => {
  const [open, setOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const run = async () => {
    if (!endpoint.tryIt) return;
    setRunning(true);
    setResult(null);
    try {
      const data = await apiClient.get(endpoint.tryIt);
      setResult({ ok: true, text: JSON.stringify(data, null, 2) });
    } catch (e) {
      setResult({ ok: false, text: getErrorMessage(e, 'The request failed.') });
    } finally {
      setRunning(false);
    }
  };

  const curl = [
    `curl -X ${endpoint.method} "$FLOWTICKET_URL${endpoint.path}${endpoint.example.query ?? ''}"`,
    '  -H "Authorization: Bearer $TOKEN"',
    ...(endpoint.example.body ? ['  -H "Content-Type: application/json"', `  -d '${JSON.stringify(endpoint.example.body)}'`] : []),
  ].join(' \\\n');

  return (
    <li className="rounded-lg border">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className="flex min-h-[44px] w-full items-center gap-3 rounded-lg p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span className={`w-16 shrink-0 rounded px-2 py-0.5 text-center text-xs font-semibold ${methodStyle[endpoint.method]}`}>{endpoint.method}</span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{endpoint.title}</span>
            <code className="block truncate text-xs text-muted-foreground">{endpoint.path}</code>
          </span>
          <Badge variant="outline" className="hidden shrink-0 sm:inline-flex">{endpoint.access}</Badge>
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden={true} />
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 border-t p-3">
          <p className="text-sm text-muted-foreground">{endpoint.description}</p>
          <Badge variant="outline" className="sm:hidden">{endpoint.access}</Badge>
          <div>
            <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Example request</h4>
            <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs"><code>{curl}</code></pre>
          </div>
          <div>
            <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">Example response</h4>
            <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs"><code>{JSON.stringify(endpoint.example.response, null, 2)}</code></pre>
          </div>
          {endpoint.tryIt && (
            <div className="space-y-2">
              <Button variant="outline" className="min-h-[44px]" onClick={() => void run()} disabled={running}>
                <Play className="mr-2 h-4 w-4" aria-hidden={true} />
                {running ? 'Running' : 'Run this request'}
              </Button>
              {result && (
                <pre
                  role={result.ok ? undefined : 'alert'}
                  className={`max-h-72 overflow-auto rounded-lg p-3 text-xs ${result.ok ? 'bg-muted' : 'bg-destructive/10 text-destructive'}`}
                >
                  <code>{result.text}</code>
                </pre>
              )}
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
};

/** Reference of the configuration-service REST endpoints (served through the gateway under /api/configurations). */
export const ConfigurationApiReference: React.FC = () => (
  <Card>
    <CardHeader>
      <CardTitle>Configuration API</CardTitle>
      <CardDescription>
        REST endpoints behind these settings. Requests go through the gateway and need a bearer token or an API key.
        Read requests can be run here with your own session.
      </CardDescription>
    </CardHeader>
    <CardContent>
      <ul className="space-y-3">
        {ENDPOINTS.map((e) => (
          <EndpointRow key={`${e.method} ${e.path}`} endpoint={e} />
        ))}
      </ul>
    </CardContent>
  </Card>
);

export default ConfigurationApiReference;
