import React, { memo, useMemo } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import type { ChartType } from '@/services/advancedAnalyticsService';

export const SERIES_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4'];

const TOOLTIP_STYLE = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 8,
  color: 'hsl(var(--card-foreground))',
};
const AXIS_TICK = { fontSize: 12, fill: 'hsl(var(--muted-foreground))' };

// Charts stay responsive with long histories: above this many points only an evenly spaced sample is drawn
// (the first and the last point are always kept).
const MAX_POINTS = 240;

export interface ChartSeries {
  name: string;
  data: number[];
}

interface HeavyAnalyticsChartProps {
  title?: string;
  description?: string;
  labels: string[];
  series: ChartSeries[];
  type?: ChartType;
  height?: number;
  /** Optional x-axis label formatter, e.g. to shorten ISO dates */
  formatLabel?: (label: string) => string;
}

function sample<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const step = (items.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => items[Math.round(i * step)]);
}

/** One chart (line, bar, area or pie) for any number of named series, memoised because big histories are costly to redraw. */
const HeavyAnalyticsChart = memo<HeavyAnalyticsChartProps>(function HeavyAnalyticsChart({
  title,
  description,
  labels,
  series,
  type = 'line',
  height = 300,
  formatLabel,
}) {
  const rows = useMemo(() => {
    const full = labels.map((label, index) => {
      const row: Record<string, string | number> = { label: formatLabel ? formatLabel(label) : label };
      series.forEach((s) => { row[s.name] = s.data[index] ?? 0; });
      return row;
    });
    return sample(full, MAX_POINTS);
  }, [labels, series, formatLabel]);

  const pieRows = useMemo(
    () => series.map((s) => ({ name: s.name, value: s.data.reduce((sum, v) => sum + (Number(v) || 0), 0) })),
    [series]
  );

  const empty = rows.length === 0 || series.length === 0;

  const body = (() => {
    if (empty) {
      return <p className="py-10 text-center text-sm text-muted-foreground">No data for this period.</p>;
    }
    const axes = (
      <>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
        <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} minTickGap={24} />
        <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} width={36} />
        <Tooltip contentStyle={TOOLTIP_STYLE} />
        {series.length > 1 && <Legend />}
      </>
    );
    return (
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer>
          {type === 'pie' ? (
            <PieChart>
              <Pie data={pieRows} dataKey="value" nameKey="name" innerRadius="55%" outerRadius="80%" paddingAngle={2}>
                {pieRows.map((_, i) => <Cell key={i} fill={SERIES_COLORS[i % SERIES_COLORS.length]} />)}
              </Pie>
              <Tooltip contentStyle={TOOLTIP_STYLE} />
              <Legend />
            </PieChart>
          ) : type === 'bar' ? (
            <BarChart data={rows}>
              {axes}
              {series.map((s, i) => <Bar key={s.name} dataKey={s.name} fill={SERIES_COLORS[i % SERIES_COLORS.length]} radius={[4, 4, 0, 0]} />)}
            </BarChart>
          ) : type === 'area' ? (
            <AreaChart data={rows}>
              {axes}
              {series.map((s, i) => (
                <Area key={s.name} type="monotone" dataKey={s.name} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} fill={SERIES_COLORS[i % SERIES_COLORS.length]} fillOpacity={0.15} strokeWidth={2} />
              ))}
            </AreaChart>
          ) : (
            <LineChart data={rows}>
              {axes}
              {series.map((s, i) => (
                <Line key={s.name} type="monotone" dataKey={s.name} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} strokeWidth={2} dot={false} />
              ))}
            </LineChart>
          )}
        </ResponsiveContainer>
      </div>
    );
  })();

  if (!title) return body;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{body}</CardContent>
    </Card>
  );
});

export default HeavyAnalyticsChart;
