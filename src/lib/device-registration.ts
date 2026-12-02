import { apiClient } from '@/lib/api-client';

const SESSION_FLAG = 'flowticket_device_registered';

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Tells the zero-trust gateway which browser the person signs in from (once per browser session), so the Devices tab of the
 * security center lists real devices. The user and tenant come from the access token on the server; failures are ignored.
 */
export async function registerThisDevice(): Promise<void> {
  try {
    if (sessionStorage.getItem(SESSION_FLAG) === '1' || !crypto?.subtle) return;
    const info = {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      language: navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      screen: `${window.screen.width}x${window.screen.height}`,
    };
    const fingerprint = await sha256Hex(Object.values(info).join('|'));
    await apiClient.post('/api/security/register-device', { fingerprint, device_info: info });
    sessionStorage.setItem(SESSION_FLAG, '1');
  } catch {
    // best effort: the app works the same without it
  }
}
