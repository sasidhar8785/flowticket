import React, { useEffect, useState } from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { apiClient } from '@/lib/api-client';
import { cn } from '@/lib/utils';

// One download per picture version, shared by every avatar on the page (the picture needs the access token, so it
// cannot be a plain <img src>). Object URLs live for the whole session.
const cache = new Map<string, Promise<string | null>>();

function loadAvatar(url: string, version: string): Promise<string | null> {
  const key = `${url}|${version}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = apiClient
      .requestBlob(url)
      .then((blob) => URL.createObjectURL(blob))
      .catch(() => null);
    cache.set(key, pending);
  }
  return pending;
}

/** Forget a user's cached picture (after uploading or removing one). */
export function clearAvatarCache(): void {
  cache.clear();
}

/** The user's picture as a displayable URL, or null while loading / when they have none. */
export function useAvatarSrc(avatarUrl?: string | null, version?: string | null): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    if (!avatarUrl || !avatarUrl.startsWith('/api/')) {
      // an absolute URL (e.g. a Google profile picture) can be shown as is
      if (avatarUrl && /^https:\/\//.test(avatarUrl)) setSrc(avatarUrl);
      return undefined;
    }
    loadAvatar(avatarUrl, version || '').then((objectUrl) => {
      if (!cancelled) setSrc(objectUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [avatarUrl, version]);
  return src;
}

interface UserAvatarProps {
  avatarUrl?: string | null;
  /** Changes when the picture changes, so a new upload is fetched instead of the cached one. */
  version?: string | null;
  initials: string;
  alt?: string;
  className?: string;
  fallbackClassName?: string;
}

export const UserAvatar: React.FC<UserAvatarProps> = ({ avatarUrl, version, initials, alt = '', className, fallbackClassName }) => {
  const src = useAvatarSrc(avatarUrl, version);
  return (
    <Avatar className={cn('h-9 w-9', className)}>
      {src && <AvatarImage src={src} alt={alt} />}
      <AvatarFallback className={fallbackClassName}>{initials}</AvatarFallback>
    </Avatar>
  );
};
