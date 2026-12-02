/**
 * Intelligent Operations Center (IOC) Service
 * 
 * Frontend service for interacting with the IOC backend (port 3040)
 * Features: Health scoring, anomaly detection, capacity planning, incident correlation
 */

import { apiClient } from '@/lib/api-client';

// Types
// Health score as the IOC backend reports it. The backend key `responseTime` actually carries the
// agent workload-balance score (it has nothing to do with response times), and it does not compute
// a sentiment score at all, so neither is exposed under those names.
interface RawHealthScore {
  overall: number;
  components: {
    ticketVolume: number;
    responseTime: number; // workload balance
    resolution: number;
    slaCompliance: number;
    sentiment?: number; // placeholder constant on the backend, intentionally ignored
  };
  trend: 'improving' | 'stable' | 'declining';
  lastUpdated: string;
}

export interface HealthScore {
  overall: number; // 0-100
  components: {
    ticketVolume: number;
    workloadBalance: number;
    resolution: number;
    slaCompliance: number;
  };
  trend: 'improving' | 'stable' | 'declining';
  lastUpdated: string;
}

// Anomaly as returned by GET /api/ioc/anomalies (snake_case, free-form `details`)
export interface AnomalyDetection {
  id: string;
  type: 'volume_spike' | 'response_delay' | 'sentiment_drop' | 'pattern_change' | string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  details: Record<string, any>;
  detected_at: string;
}

export interface CapacityForecast {
  // Backend returns { status: 'insufficient_data', message } when there is not enough history.
  status?: 'insufficient_data';
  message?: string;
  forecast?: Array<{
    date: string;
    predicted_tickets: number;
    confidence_interval: { lower: number; upper: number };
  }>;
  summary?: {
    average_daily_volume: number;
    trend_direction: 'increasing' | 'stable' | 'decreasing';
    trend_percent: number;
    peak_forecast: number;
  };
  capacity_planning?: {
    current_agents: number;
    recommended_agents: number;
    staffing_gap: number;
    recommendation: string;
  };
  confidence?: number;
}

export interface PerformanceMetrics {
  timeframe: { duration: string; start: string; end: string };
  ticket_metrics: {
    total_created: number;
    total_resolved: number;
    total_closed: number;
    resolution_rate: number;
    throughput: number;
  };
  response_time: { average_minutes: number; median_minutes: number; status: string };
  resolution_time: { average_hours: number; median_hours: number; status: string };
  agent_performance: {
    active_agents: number;
    current_open_tickets: number;
    avg_tickets_per_agent: number;
    workload_status: string;
  };
  current_state: { open_tickets: number; resolved_total: number; closed_total: number };
  last_updated: string;
}

// GET /api/ioc/dashboard
export interface IocDashboard {
  health_score: HealthScore;
  active_anomalies: number;
  anomaly_summary: AnomalyDetection[];
  active_incidents: number;
  critical_incidents: number;
  capacity_status: {
    open_tickets: number;
    active_agents: number;
    tickets_per_agent: number;
    status: 'healthy' | 'busy' | 'overloaded';
  };
  last_updated: string;
}

function normalizeHealthScore(raw: RawHealthScore): HealthScore {
  if (!raw || typeof raw !== 'object' || typeof raw.overall !== 'number' || !raw.components) {
    throw new Error('Unexpected health score response from the operations service');
  }
  return {
    overall: raw.overall,
    components: {
      ticketVolume: raw.components.ticketVolume,
      workloadBalance: raw.components.responseTime,
      resolution: raw.components.resolution,
      slaCompliance: raw.components.slaCompliance,
    },
    trend: raw.trend,
    lastUpdated: raw.lastUpdated,
  };
}

class IntelligentOpsService {
  private baseUrl = '/api/ioc';

  // Health Scoring. apiClient already unwraps { success: true, data } so the response IS the data.
  async getHealthScore(timeframe: string = '30d'): Promise<HealthScore> {
    const response = await apiClient.get<RawHealthScore>(`${this.baseUrl}/health-score`, {
      params: { timeframe }
    });
    return normalizeHealthScore(response);
  }

  // Anomaly Detection (detection only: the backend has no acknowledge endpoint)
  async getAnomalies(severity?: string, timeframe: string = '30d'): Promise<AnomalyDetection[]> {
    return apiClient.get<AnomalyDetection[]>(`${this.baseUrl}/anomalies`, {
      params: { ...(severity ? { severity } : {}), timeframe }
    });
  }

  // Capacity Planning
  async getCapacityForecast(periods: number = 7): Promise<CapacityForecast> {
    return apiClient.get<CapacityForecast>(`${this.baseUrl}/capacity/forecast`, {
      params: { periods }
    });
  }

  // Real-time Operations Dashboard Data
  async getDashboardData(): Promise<IocDashboard> {
    const response = await apiClient.get<IocDashboard & { health_score: RawHealthScore }>(`${this.baseUrl}/dashboard`);
    return { ...response, health_score: normalizeHealthScore(response.health_score as unknown as RawHealthScore) };
  }

  // Performance Metrics
  async getPerformanceMetrics(timeframe: string = '30d'): Promise<PerformanceMetrics> {
    return apiClient.get<PerformanceMetrics>(`${this.baseUrl}/metrics/performance`, {
      params: { timeframe }
    });
  }
}

export const intelligentOpsService = new IntelligentOpsService();
export default intelligentOpsService;
