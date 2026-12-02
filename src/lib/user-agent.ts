/** Short, human description of a browser user-agent string, e.g. "Chrome on macOS". */
export function describeUserAgent(ua?: string | null): { browser: string; os: string; mobile: boolean; label: string } {
  const s = ua || '';
  if (!s) return { browser: 'Unknown browser', os: 'Unknown device', mobile: false, label: 'Unknown device' };

  let browser = 'Browser';
  if (/Edg\//.test(s)) browser = 'Edge';
  else if (/OPR\/|Opera/.test(s)) browser = 'Opera';
  else if (/Firefox\//.test(s)) browser = 'Firefox';
  else if (/Electron\//.test(s)) browser = 'Desktop app';
  else if (/Chrome\//.test(s) || /CriOS\//.test(s)) browser = 'Chrome';
  else if (/Safari\//.test(s)) browser = 'Safari';
  else if (/^curl\//i.test(s)) browser = 'curl';
  else if (/^node/i.test(s)) browser = 'Node.js client';

  let os = '';
  if (/iPhone|iPad|iPod/.test(s)) os = 'iOS';
  else if (/Android/.test(s)) os = 'Android';
  else if (/Mac OS X|Macintosh/.test(s)) os = 'macOS';
  else if (/Windows/.test(s)) os = 'Windows';
  else if (/CrOS/.test(s)) os = 'ChromeOS';
  else if (/Linux/.test(s)) os = 'Linux';

  const mobile = /Mobi|iPhone|Android/.test(s);
  return { browser, os, mobile, label: os ? `${browser} on ${os}` : browser };
}
