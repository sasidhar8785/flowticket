import { useCallback, useEffect, useState } from 'react';
import { apiClient } from '@/lib/api-client';

/** System status of the custom-field workflow engine (GET /api/custom-fields-workflows/status). */
export function useCustomFieldsStatus() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await apiClient.request('/api/custom-fields-workflows/status'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);
  return { status, loading, error, reload };
}
