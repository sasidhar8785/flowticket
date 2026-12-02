/**
 * Advanced analytics (advanced-analytics-service, gateway prefix /api/analytics/advanced/*):
 * dashboard summary, metric series for charts, forecasts, anomaly detection and quick reports.
 */
import { apiClient } from '@/lib/api-client';

export type AnalyticsRange = '24h' | '7d' | '30d' | '90d';

export interface AdvancedDashboard {
  tickets: { total: number; open: number; in_progress: number; waiting?: number; resolved: number; critical: number; high: number };
  users: { total_users: number; active_users: number };
  performance: { avg_resolution_hours: number; avg_response_time: number; resolution_rate: number };
  sla: { total: number; breached: number; compliance_rate: number };
  trends: Array<{ period: string; created: number; resolved: number }>;
  summary: { total_tickets: number; resolution_rate: number; avg_response_time: number; sla_compliance: number };
}

export type ChartType = 'line' | 'bar' | 'area' | 'pie';

export const METRIC_OPTIONS = [
  { value: 'tickets', label: 'Tickets created' },
  { value: 'tickets_resolved', label: 'Tickets resolved' },
  { value: 'tickets_open', label: 'Tickets still open' },
  { value: 'tickets_critical', label: 'Critical tickets' },
  { value: 'sla_breaches', label: 'SLA breaches' },
] as const;

export interface ChartResult {
  chart_type: ChartType;
  data: {
    labels?: string[];
    datasets: Array<{ label: string; data: number[] }>;
  };
}

export interface ForecastResult {
  metric: string;
  prediction_type: string;
  forecast_days: number;
  prediction: {
    predictions: Array<{ date: string; predicted_value: number }>;
    confidence: number;
    model_type: string;
    trend_direction?: 'increasing' | 'decreasing' | 'stable';
  };
}

export interface AnomalyResult {
  metric: string;
  anomalies: Array<{ date: string; value: number; z_score: number; direction: 'spike' | 'drop'; expected: number }>;
  sensitivity: number;
}

export type QuickReportType = 'performance' | 'sla' | 'user_activity';

export interface QuickReport {
  report_type: QuickReportType;
  data: { summary: Record<string, number>; records: Array<Record<string, unknown>> };
  total_records: number;
}

export interface LiveMetrics {
  tickets?: { total: string | number; open: string | number; in_progress: string | number; resolved: string | number; last_hour: string | number };
  users?: { total_users: string | number; active_last_hour: string | number; active_today: string | number };
  performance?: { avg_resolution_hours: string | number | null; resolution_rate: number | null };
}

const BASE = '/api/analytics/advanced';

export const advancedAnalyticsService = {
  getDashboard: (range: AnalyticsRange) => apiClient.get<AdvancedDashboard>(`${BASE}/dashboard`, { params: { range } }),

  getChart: (chartType: ChartType, metrics: string[], timeRange: AnalyticsRange) =>
    apiClient.post<ChartResult>(`${BASE}/chart`, { chart_type: chartType, metrics, time_range: timeRange }),

  getForecast: (metric: string, predictionType: 'linear' | 'polynomial' | 'trend', forecastDays: number) =>
    apiClient.post<ForecastResult>(`${BASE}/predict`, { metric, prediction_type: predictionType, forecast_days: forecastDays }),

  getAnomalies: (metric: string, sensitivity: number) =>
    apiClient.get<AnomalyResult>(`${BASE}/anomalies`, { params: { metric, sensitivity } }),

  runQuickReport: (reportType: QuickReportType, start?: string, end?: string) =>
    apiClient.post<QuickReport>(`${BASE}/report`, {
      report_type: reportType,
      time_range: { ...(start ? { start } : {}), ...(end ? { end } : {}) },
    }),
};
