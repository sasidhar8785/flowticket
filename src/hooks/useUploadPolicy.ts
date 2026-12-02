import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api-client';
import { DEFAULT_UPLOAD_POLICY, mergeUploadPolicy, type UploadPolicy } from '@/lib/upload-policy';

let cached: UploadPolicy | null = null;
let inflight: Promise<UploadPolicy> | null = null;

/** The server's live upload limits (GET /api/files/policy), fetched once per page load; the defaults when it cannot be reached. */
export function loadUploadPolicy(): Promise<UploadPolicy> {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = Promise.resolve()
      .then(() => apiClient.request<unknown>('/api/files/policy'))
      .then((data) => { cached = mergeUploadPolicy(data); return cached; })
      .catch(() => DEFAULT_UPLOAD_POLICY)
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/** Test helper: forget the cached answer. */
export function resetUploadPolicyCache() {
  cached = null;
  inflight = null;
}

export function useUploadPolicy(): UploadPolicy {
  const [policy, setPolicy] = useState<UploadPolicy>(cached ?? DEFAULT_UPLOAD_POLICY);
  useEffect(() => {
    let active = true;
    loadUploadPolicy().then((p) => { if (active) setPolicy(p); });
    return () => { active = false; };
  }, []);
  return policy;
}
