import React, { useState, useCallback } from 'react';
import { Plus, Trash2, Database, Filter, Group, ArrowUpDown, Hash, ChevronDown, ChevronUp, Code } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  DATA_SOURCE_SCHEMAS,
  AGGREGATION_OPTIONS,
  FILTER_OPERATORS,
  getFilterableFields,
  getGroupableFields,
  getAggregatableFields,
} from '@/lib/dashboard-schemas';
import type { PanelQuery, QueryFilter, QueryGroupBy, QueryMetric, DataSource } from '@/types/dashboard.types';

interface QueryBuilderProps {
  query: PanelQuery;
  onChange: (query: PanelQuery) => void;
  onRemove?: () => void;
  index: number;
}

export function QueryBuilder({ query: rawQuery, onChange, onRemove, index }: QueryBuilderProps) {
  // Ensure query has all required properties with safe defaults
  const query: PanelQuery = {
    id: rawQuery.id || `query-${Date.now()}`,
    dataSource: rawQuery.dataSource || 'tickets',
    metrics: rawQuery.metrics || [],
    groupBy: rawQuery.groupBy || [],
    filters: rawQuery.filters || [],
    orderBy: rawQuery.orderBy,
    limit: rawQuery.limit,
    rawQuery: rawQuery.rawQuery,
  };
  
  const [showRawQuery, setShowRawQuery] = useState(false);
  const [expandedSections, setExpandedSections] = useState({
    metrics: true,
    groupBy: true,
    filters: true,
    advanced: false,
  });

  const toggleSection = (section: keyof typeof expandedSections) => {
    setExpandedSections(prev => ({ ...prev, [section]: !prev[section] }));
  };

  const schema = DATA_SOURCE_SCHEMAS.find(s => s.type === query.dataSource);
  const filterableFields = getFilterableFields(query.dataSource);
  const groupableFields = getGroupableFields(query.dataSource);
  const aggregatableFields = getAggregatableFields(query.dataSource);

  const updateDataSource = (type: DataSource['type']) => {
    onChange({
      ...query,
      dataSource: type,
      metrics: [],
      groupBy: [],
      filters: [],
    });
  };

  // Metrics
  const addMetric = () => {
    onChange({
      ...query,
      metrics: [
        ...query.metrics,
        { field: '*', aggregation: 'count', alias: '' },
      ],
    });
  };

  const updateMetric = (idx: number, updates: Partial<QueryMetric>) => {
    onChange({
      ...query,
      metrics: query.metrics.map((m, i) => (i === idx ? { ...m, ...updates } : m)),
    });
  };

  const removeMetric = (idx: number) => {
    onChange({
      ...query,
      metrics: query.metrics.filter((_, i) => i !== idx),
    });
  };

  // Group By
  const addGroupBy = () => {
    const firstField = groupableFields[0];
    onChange({
      ...query,
      groupBy: [
        ...query.groupBy,
        { field: firstField?.name || '', interval: undefined },
      ],
    });
  };

  const updateGroupBy = (idx: number, updates: Partial<QueryGroupBy>) => {
    onChange({
      ...query,
      groupBy: query.groupBy.map((g, i) => (i === idx ? { ...g, ...updates } : g)),
    });
  };

  const removeGroupBy = (idx: number) => {
    onChange({
      ...query,
      groupBy: query.groupBy.filter((_, i) => i !== idx),
    });
  };

  // Filters
  const addFilter = () => {
    const firstField = filterableFields[0];
    onChange({
      ...query,
      filters: [
        ...query.filters,
        { field: firstField?.name || '', operator: 'eq', value: '', enabled: true },
      ],
    });
  };

  const updateFilter = (idx: number, updates: Partial<QueryFilter>) => {
    onChange({
      ...query,
      filters: query.filters.map((f, i) => (i === idx ? { ...f, ...updates } : f)),
    });
  };

  const removeFilter = (idx: number) => {
    onChange({
      ...query,
      filters: query.filters.filter((_, i) => i !== idx),
    });
  };

  return (
    <Card className="border-l-4 border-l-blue-500">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm flex items-center gap-2">
            <Badge variant="outline">Query {String.fromCharCode(65 + index)}</Badge>
            <span className="text-muted-foreground">{schema?.name || query.dataSource}</span>
          </CardTitle>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowRawQuery(!showRawQuery)}
              className="h-7"
            >
              <Code className="h-3 w-3 mr-1" />
              {showRawQuery ? 'Visual' : 'Raw'}
            </Button>
            {onRemove && (
              <Button variant="ghost" size="sm" onClick={onRemove} className="h-7 text-destructive">
                <Trash2 className="h-3 w-3" />
              </Button>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {showRawQuery ? (
          <div className="space-y-2">
            <Label>Raw Query (SQL-like)</Label>
            <Textarea
              value={query.rawQuery || ''}
              onChange={(e) => onChange({ ...query, rawQuery: e.target.value })}
              placeholder="SELECT COUNT(*) FROM tickets WHERE status = 'open' GROUP BY priority"
              rows={4}
              className="font-mono text-sm"
            />
          </div>
        ) : (
          <>
            {/* Data Source */}
            <div className="space-y-2">
              <Label className="flex items-center gap-2">
                <Database className="h-4 w-4" />
                Data Source
              </Label>
              <Select value={query.dataSource} onValueChange={updateDataSource}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DATA_SOURCE_SCHEMAS.map((ds) => (
                    <SelectItem key={ds.type} value={ds.type}>
                      {ds.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Metrics */}
            <Collapsible open={expandedSections.metrics} onOpenChange={() => toggleSection('metrics')}>
              <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                <Label className="flex items-center gap-2 cursor-pointer">
                  <Hash className="h-4 w-4" />
                  Metrics ({query.metrics.length})
                </Label>
                {expandedSections.metrics ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2 mt-2">
                {query.metrics.map((metric, idx) => (
                  <div key={idx} className="flex items-center gap-2 p-2 bg-muted/50 rounded-md">
                    <Select
                      value={metric.aggregation}
                      onValueChange={(v) => updateMetric(idx, { aggregation: v as QueryMetric['aggregation'] })}
                    >
                      <SelectTrigger className="w-[120px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {AGGREGATION_OPTIONS.map((agg) => (
                          <SelectItem key={agg.value} value={agg.value}>
                            {agg.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span className="text-muted-foreground">(</span>
                    <Select
                      value={metric.field}
                      onValueChange={(v) => updateMetric(idx, { field: v })}
                    >
                      <SelectTrigger className="flex-1">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="*">* (All)</SelectItem>
                        {aggregatableFields.map((f) => (
                          <SelectItem key={f.name} value={f.name}>
                            {f.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <span className="text-muted-foreground">)</span>
                    <Input
                      placeholder="Alias"
                      value={metric.alias || ''}
                      onChange={(e) => updateMetric(idx, { alias: e.target.value })}
                      className="w-[100px]"
                    />
                    <Button variant="ghost" size="sm" onClick={() => removeMetric(idx)}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addMetric} className="w-full">
                  <Plus className="h-3 w-3 mr-1" /> Add Metric
                </Button>
              </CollapsibleContent>
            </Collapsible>

            {/* Group By */}
            <Collapsible open={expandedSections.groupBy} onOpenChange={() => toggleSection('groupBy')}>
              <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                <Label className="flex items-center gap-2 cursor-pointer">
                  <Group className="h-4 w-4" />
                  Group By ({query.groupBy.length})
                </Label>
                {expandedSections.groupBy ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2 mt-2">
                {query.groupBy.map((group, idx) => {
                  const field = schema?.fields.find(f => f.name === group.field);
                  const isDateField = field?.type === 'date';
                  return (
                    <div key={idx} className="flex items-center gap-2 p-2 bg-muted/50 rounded-md">
                      <Select
                        value={group.field}
                        onValueChange={(v) => updateGroupBy(idx, { field: v })}
                      >
                        <SelectTrigger className="flex-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {groupableFields.map((f) => (
                            <SelectItem key={f.name} value={f.name}>
                              {f.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {isDateField && (
                        <Select
                          value={group.interval || 'day'}
                          onValueChange={(v) => updateGroupBy(idx, { interval: v })}
                        >
                          <SelectTrigger className="w-[100px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="hour">Hour</SelectItem>
                            <SelectItem value="day">Day</SelectItem>
                            <SelectItem value="week">Week</SelectItem>
                            <SelectItem value="month">Month</SelectItem>
                          </SelectContent>
                        </Select>
                      )}
                      <Button variant="ghost" size="sm" onClick={() => removeGroupBy(idx)}>
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  );
                })}
                <Button variant="outline" size="sm" onClick={addGroupBy} className="w-full">
                  <Plus className="h-3 w-3 mr-1" /> Add Group By
                </Button>
              </CollapsibleContent>
            </Collapsible>

            {/* Filters */}
            <Collapsible open={expandedSections.filters} onOpenChange={() => toggleSection('filters')}>
              <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                <Label className="flex items-center gap-2 cursor-pointer">
                  <Filter className="h-4 w-4" />
                  Filters ({query.filters.filter(f => f.enabled).length})
                </Label>
                {expandedSections.filters ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2 mt-2">
                {query.filters.map((filter, idx) => (
                  <div key={idx} className="flex items-center gap-2 p-2 bg-muted/50 rounded-md">
                    <Switch
                      checked={filter.enabled}
                      onCheckedChange={(v) => updateFilter(idx, { enabled: v })}
                    />
                    <Select
                      value={filter.field}
                      onValueChange={(v) => updateFilter(idx, { field: v })}
                    >
                      <SelectTrigger className="w-[140px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {filterableFields.map((f) => (
                          <SelectItem key={f.name} value={f.name}>
                            {f.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={filter.operator}
                      onValueChange={(v) => updateFilter(idx, { operator: v as QueryFilter['operator'] })}
                    >
                      <SelectTrigger className="w-[120px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {FILTER_OPERATORS.map((op) => (
                          <SelectItem key={op.value} value={op.value}>
                            {op.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      placeholder="Value"
                      value={String(filter.value)}
                      onChange={(e) => updateFilter(idx, { value: e.target.value })}
                      className="flex-1"
                    />
                    <Button variant="ghost" size="sm" onClick={() => removeFilter(idx)}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={addFilter} className="w-full">
                  <Plus className="h-3 w-3 mr-1" /> Add Filter
                </Button>
              </CollapsibleContent>
            </Collapsible>

            {/* Advanced Options */}
            <Collapsible open={expandedSections.advanced} onOpenChange={() => toggleSection('advanced')}>
              <CollapsibleTrigger className="flex items-center justify-between w-full py-2">
                <Label className="flex items-center gap-2 cursor-pointer">
                  <ArrowUpDown className="h-4 w-4" />
                  Advanced Options
                </Label>
                {expandedSections.advanced ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-3 mt-2">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs">Order By</Label>
                    <Select
                      value={query.orderBy?.field || '__none__'}
                      onValueChange={(v) =>
                        onChange({
                          ...query,
                          orderBy: v && v !== '__none__' ? { field: v, direction: query.orderBy?.direction || 'desc' } : undefined,
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="None" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">None</SelectItem>
                        {schema?.fields.map((f) => (
                          <SelectItem key={f.name} value={f.name}>
                            {f.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Direction</Label>
                    <Select
                      value={query.orderBy?.direction || 'desc'}
                      onValueChange={(v) =>
                        onChange({
                          ...query,
                          orderBy: query.orderBy
                            ? { ...query.orderBy, direction: v as 'asc' | 'desc' }
                            : undefined,
                        })
                      }
                      disabled={!query.orderBy?.field}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="asc">Ascending</SelectItem>
                        <SelectItem value="desc">Descending</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Limit Results</Label>
                  <Input
                    type="number"
                    placeholder="No limit"
                    value={query.limit || ''}
                    onChange={(e) =>
                      onChange({
                        ...query,
                        limit: e.target.value ? parseInt(e.target.value) : undefined,
                      })
                    }
                  />
                </div>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
      </CardContent>
    </Card>
  );
}

interface MultiQueryBuilderProps {
  queries: PanelQuery[];
  onChange: (queries: PanelQuery[]) => void;
}

export function MultiQueryBuilder({ queries: rawQueries, onChange }: MultiQueryBuilderProps) {
  // Ensure there's always at least one default query
  const queries = rawQueries && rawQueries.length > 0 ? rawQueries : [
    {
      id: `query-${Date.now()}`,
      dataSource: 'tickets' as const,
      metrics: [{ field: '*', aggregation: 'count' as const, alias: '' }],
      groupBy: [],
      filters: [],
    }
  ];
  
  const addQuery = () => {
    onChange([
      ...queries,
      {
        id: `query-${Date.now()}`,
        dataSource: 'tickets',
        metrics: [{ field: '*', aggregation: 'count', alias: '' }],
        groupBy: [],
        filters: [],
      },
    ]);
  };

  const updateQuery = (index: number, query: PanelQuery) => {
    onChange(queries.map((q, i) => (i === index ? query : q)));
  };

  const removeQuery = (index: number) => {
    onChange(queries.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-4">
      {queries.map((query, index) => (
        <QueryBuilder
          key={query.id}
          query={query}
          onChange={(q) => updateQuery(index, q)}
          onRemove={queries.length > 1 ? () => removeQuery(index) : undefined}
          index={index}
        />
      ))}
      <Button variant="outline" onClick={addQuery} className="w-full">
        <Plus className="h-4 w-4 mr-2" /> Add Query
      </Button>
    </div>
  );
}

export default QueryBuilder;
