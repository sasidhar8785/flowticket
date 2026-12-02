import { useCallback, useEffect, useState } from 'react';
import { mcpClientService, type McpServerTools } from '@/services/mcpClientService';
import { registerSchema } from './schemaForm';

/**
 * Enabled tools of the tenant's enabled MCP servers, for pickers. One request is shared by all fields on screen (a short
 * cache plus an in-flight promise), and every loaded schema is registered for the workflow form validation.
 */
let cache: { at: number; data: McpServerTools[] } | null = null;
let inflight: Promise<McpServerTools[]> | null = null;
const TTL_MS = 10_000;

export const invalidateAvailableMcpTools = () => { cache = null; };

function fetchAvailable(force = false): Promise<McpServerTools[]> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.data);
  if (!inflight) {
    inflight = mcpClientService
      .available()
      .then((data) => {
        for (const s of data) for (const t of s.tools) registerSchema(s.serverId, t.name, t.inputSchema);
        cache = { at: Date.now(), data };
        return data;
      })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

export function useAvailableMcpTools() {
  const [servers, setServers] = useState<McpServerTools[] | null>(cache?.data ?? null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback((force = false) => {
    setError(null);
    fetchAvailable(force)
      .then(setServers)
      .catch((e) => { setServers([]); setError(e instanceof Error ? e.message : 'MCP tools could not be loaded'); });
  }, []);

  useEffect(() => { load(); }, [load]);

  return { servers, loading: servers === null, error, reload: () => load(true) };
}
