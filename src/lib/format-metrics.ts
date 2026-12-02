/**
 * One way to write a duration or a percentage that comes from the core ticket metrics, so the same value reads the
 * same on the Dashboard, Analytics, Reports, Operations center and SLA pages.
 */

/** Hours -> "37 min", "18.8 h", "2.1 days". `null` -> "None yet". */
export const formatHours = (hours: number | null | undefined): string => {
  if (hours == null || !Number.isFinite(hours)) return 'None yet';
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) return `${hours.toFixed(1)} h`;
  return `${(hours / 24).toFixed(1)} days`;
};

/** Minutes -> same style as formatHours. */
export const formatMinutes = (minutes: number | null | undefined): string =>
  formatHours(minutes == null ? null : minutes / 60);

/** 64.6 -> "65%". `null` -> "None yet". */
export const formatPercent = (value: number | null | undefined): string =>
  value == null || !Number.isFinite(value) ? 'None yet' : `${Math.round(value)}%`;
