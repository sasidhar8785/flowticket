/** Input rules of the dashboard and custom report routes (see shared/validate.js). */
import { text, list, object, bool, int, oneOf, isoDate, LIMITS } from '../../shared/validate.js';

// Dashboard body rules (shape and length only; panels are free-form widget configs, bounded in count and size).
export const dashboardSchema = (partial) => ({
  name: text({ max: LIMITS.name, required: !partial, label: 'Dashboard name' }),
  description: text({ max: LIMITS.summary, multiline: true, required: false, nullable: true, min: 0 }),
  panels: list(object({ maxBytes: 200000 }), { required: false, max: 100, unique: false }),
  global_filters: object({ required: false }),
  time_range: text({ max: 30, required: false }),
  auto_refresh: bool({ required: false }),
  refresh_interval: int({ min: 5, max: 86400, required: false }),
  layout: oneOf(['grid', 'free'], { required: false }),
  tags: list(text({ max: 50 }), { required: false, max: 50 }),
  is_public: bool({ required: false }),
});

// Shape and length of a custom report definition. Column / group / sort names are matched against an identifier pattern
// (safeIdentifier) and then used as tickets columns; the values of filters are bound parameters.
const filterList = list(text({ max: 100, label: 'Filter value' }), { required: false, max: 50 });
const reportFiltersRule = (value, field) => {
  const f = object({ required: false, maxKeys: 30 })(value, field);
  if (f === undefined) return undefined;
  const out = { ...f };
  for (const key of ['status', 'priority', 'category']) if (f[key] !== undefined && f[key] !== null) out[key] = filterList(f[key], `filters.${key}`);
  for (const key of ['startDate', 'endDate']) if (f[key] !== undefined && f[key] !== null && f[key] !== '') out[key] = isoDate({ label: key === 'startDate' ? 'Start date' : 'End date' })(f[key], `filters.${key}`);
  return out;
};
export const customReportSchema = {
  reportName: text({ max: LIMITS.name, label: 'Report name' }),
  description: text({ max: LIMITS.summary, multiline: true, required: false, nullable: true, min: 0 }),
  filters: reportFiltersRule,
  columns: list(text({ max: 64 }), { required: false, max: 60 }),
  groupBy: text({ max: 64, required: false }),
  sortBy: text({ max: 64, required: false }),
  sortOrder: oneOf(['ASC', 'DESC', 'asc', 'desc'], { required: false, label: 'Sort order' }),
  limit: int({ min: 1, max: 10000, required: false, label: 'Limit' }),
  aggregations: list(object({ maxKeys: 10 }), { required: false, max: 30, unique: false }),
};
