import React, { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { apiClient } from '@/lib/api-client';

interface Key { id: string; name: string; key_prefix: string | null; scopes: string[]; is_active: boolean; revoked_at: string | null; last_used_at: string | null; expires_at: string | null }
const day = (v?: string | null) => (v ? new Date(v).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'Never');

/** API keys tab of the tenant dialog: read-only list of the tenant's keys; creating and revoking happens in Settings > API keys. */
export const TenantApiKeysPanel: React.FC<{ tenantId: string }> = ({ tenantId }) => {
  const [keys, setKeys] = useState<Key[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setKeys(null);
    setError(false);
    apiClient.request('/api/api-keys', { headers: { 'X-Tenant-ID': tenantId } })
      .then((r) => { if (active) setKeys(Array.isArray(r) ? r : (r?.data ?? [])); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [tenantId]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">API keys</CardTitle>
        <CardDescription>Keys that let integrations call this tenant's API. Secrets are never shown again after creation.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <p role="alert" className="py-6 text-center text-sm text-muted-foreground">API keys could not be loaded.</p>
        ) : keys === null ? (
          <Skeleton className="h-20 w-full" aria-busy="true" />
        ) : keys.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">This tenant has no API keys.</p>
        ) : (
          <ul className="divide-y rounded-lg border">
            {keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1"><span className="font-medium">{k.name}</span>{k.key_prefix && <code className="ml-2 text-xs text-muted-foreground">{k.key_prefix}…</code>}</span>
                <span className="text-xs text-muted-foreground">Last used {day(k.last_used_at)}</span>
                <Badge variant={k.is_active && !k.revoked_at ? 'default' : 'secondary'}>{k.revoked_at ? 'Revoked' : k.is_active ? 'Active' : 'Inactive'}</Badge>
              </li>
            ))}
          </ul>
        )}
        <Button asChild variant="outline" className="min-h-[44px]"><Link to="/settings/api-keys">Manage API keys</Link></Button>
        <p className="text-xs text-muted-foreground">The API keys page under Settings manages the keys of the organization you are signed in to.</p>
      </CardContent>
    </Card>
  );
};

export default TenantApiKeysPanel;
