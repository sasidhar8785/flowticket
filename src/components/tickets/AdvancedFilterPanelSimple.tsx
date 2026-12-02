import React, { useState, useEffect, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { TICKET_STATUS_OPTIONS } from '@/lib/ticket-meta';
import { format } from 'date-fns';
import { 
  Search, 
  Filter, 
  X, 
  Calendar as CalendarIcon,
  Users,
  Tag,
  AlertTriangle,
  Clock,
  Settings,
  Save,
  Trash2,
  ChevronDown,
  Plus,
  Bookmark,
  User,
  CheckCircle2,
  Circle,
  Pause,
  XCircle,
  TrendingUp
} from 'lucide-react';

export interface AdvancedFilter {
  id: string;
  type: 'text' | 'select' | 'multiselect' | 'date' | 'daterange' | 'user' | 'tag';
  field: string;
  operator: 'equals' | 'contains' | 'startsWith' | 'endsWith' | 'in' | 'between' | 'gt' | 'lt' | 'gte' | 'lte';
  value: any;
  label: string;
}

export interface FilterPreset {
  id: string;
  name: string;
  description?: string;
  filters: AdvancedFilter[];
  isPublic?: boolean;
  createdBy: string;
  createdAt: Date;
}

interface AdvancedFilterPanelProps {
  onFiltersChange: (filters: AdvancedFilter[]) => void;
  onResultCountChange: (count: number) => void;
  totalCount: number;
  className?: string;
}

// Same statuses the server accepts (see lib/ticket-meta.ts); the ticket list itself uses TicketFilterBar.
const STATUS_OPTIONS = TICKET_STATUS_OPTIONS.map((option) => ({ value: option.value, label: option.label, color: '' }));

const PRIORITY_OPTIONS = [
  { value: 'low', label: 'Low', color: 'bg-green-100 text-green-800' },
  { value: 'medium', label: 'Medium', color: 'bg-yellow-100 text-yellow-800' },
  { value: 'high', label: 'High', color: 'bg-orange-100 text-orange-800' },
  { value: 'critical', label: 'Critical', color: 'bg-red-100 text-red-800' },
];

export const AdvancedFilterPanel: React.FC<AdvancedFilterPanelProps> = ({
  onFiltersChange,
  onResultCountChange,
  totalCount,
  className
}) => {
  const [activeFilters, setActiveFilters] = useState<AdvancedFilter[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  
  // Quick filter presets
  const quickFilters = [
    {
      id: 'my-tickets',
      label: 'My Tickets',
      icon: <User className="h-4 w-4" />,
      filters: [{
        id: 'assignee-me',
        type: 'user' as const,
        field: 'assignee',
        operator: 'equals' as const,
        value: 'current_user',
        label: 'Assigned to: Me'
      }]
    },
    {
      id: 'urgent',
      label: 'Urgent',
      icon: <AlertTriangle className="h-4 w-4" />,
      variant: 'destructive' as const,
      filters: [{
        id: 'priority-urgent',
        type: 'multiselect' as const,
        field: 'priority',
        operator: 'in' as const,
        value: ['high', 'critical'],
        label: 'Priority: High, Critical'
      }]
    },
    {
      id: 'open',
      label: 'Open',
      icon: <CheckCircle2 className="h-4 w-4" />,
      filters: [{
        id: 'status-open',
        type: 'multiselect' as const,
        field: 'status',
        operator: 'in' as const,
        value: ['open', 'in_progress', 'waiting'],
        label: 'Status: Open, In progress, Waiting'
      }]
    }
  ];

  // Apply search term as a filter
  useEffect(() => {
    const newFilters = [...activeFilters.filter(f => f.id !== 'search')];
    
    if (searchTerm.trim()) {
      newFilters.push({
        id: 'search',
        type: 'text',
        field: 'title',
        operator: 'contains',
        value: searchTerm,
        label: `Search: "${searchTerm}"`
      });
    }
    
    setActiveFilters(newFilters);
    onFiltersChange(newFilters);
  }, [searchTerm, onFiltersChange]);

  const handleQuickFilter = (quickFilter: typeof quickFilters[0]) => {
    const isActive = quickFilter.filters.every(qf => 
      activeFilters.some(af => 
        af.field === qf.field && 
        af.operator === qf.operator &&
        JSON.stringify(af.value) === JSON.stringify(qf.value)
      )
    );

    let newFilters;
    if (isActive) {
      // Remove quick filter
      newFilters = activeFilters.filter(af => 
        !quickFilter.filters.some(qf => 
          af.field === qf.field && 
          af.operator === qf.operator &&
          JSON.stringify(af.value) === JSON.stringify(qf.value)
        )
      );
    } else {
      // Add quick filter
      newFilters = [...activeFilters];
      quickFilter.filters.forEach(qf => {
        const existingIndex = newFilters.findIndex(af => af.field === qf.field);
        if (existingIndex >= 0) {
          newFilters[existingIndex] = qf;
        } else {
          newFilters.push(qf);
        }
      });
    }

    setActiveFilters(newFilters);
    onFiltersChange(newFilters);
  };

  const removeFilter = (filterId: string) => {
    const newFilters = activeFilters.filter(f => f.id !== filterId);
    setActiveFilters(newFilters);
    onFiltersChange(newFilters);
    
    // If it's search filter, clear search term
    if (filterId === 'search') {
      setSearchTerm('');
    }
  };

  const clearAllFilters = () => {
    setActiveFilters([]);
    setSearchTerm('');
    onFiltersChange([]);
  };

  const isQuickFilterActive = (quickFilter: typeof quickFilters[0]) => {
    return quickFilter.filters.every(qf => 
      activeFilters.some(af => 
        af.field === qf.field && 
        af.operator === qf.operator &&
        JSON.stringify(af.value) === JSON.stringify(qf.value)
      )
    );
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        document.getElementById('search-input')?.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div className={cn("space-y-4", className)}>
      {/* Search Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            id="search-input"
            placeholder="Search tickets, descriptions, assignees... (Press / to focus)"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="pl-10 pr-4"
          />
          {searchTerm && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setSearchTerm('')}
              className="absolute right-1 top-1/2 transform -translate-y-1/2 h-6 w-6 p-0"
            >
              <X className="h-3 w-3" />
            </Button>
          )}
        </div>
        
        <Button
          variant="outline"
          onClick={() => setShowAdvanced(!showAdvanced)}
          className="flex items-center gap-2"
        >
          <Filter className="h-4 w-4" />
          Advanced
          <ChevronDown className={cn("h-4 w-4 transition-transform", showAdvanced && "rotate-180")} />
        </Button>
      </div>

      {/* Quick Filter Buttons */}
      <div className="flex flex-wrap gap-2">
        {quickFilters.map((filter) => {
          const isActive = isQuickFilterActive(filter);
          
          return (
            <Button
              key={filter.id}
              variant={isActive ? 'default' : (filter.variant || 'outline')}
              size="sm"
              onClick={() => handleQuickFilter(filter)}
              className={cn(
                "flex items-center gap-2 transition-all duration-200",
                isActive && "ring-2 ring-primary ring-offset-2"
              )}
            >
              {filter.icon}
              <span>{filter.label}</span>
            </Button>
          );
        })}
        
        {/* Clear All Filters Button */}
        {activeFilters.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={clearAllFilters}
            className="flex items-center gap-2 text-muted-foreground hover:text-foreground border-dashed border"
          >
            <XCircle className="h-4 w-4" />
            Clear All
            <Badge variant="outline" className="ml-1 text-xs px-1 py-0">
              {activeFilters.length}
            </Badge>
          </Button>
        )}
      </div>

      {/* Active Filter Chips */}
      {activeFilters.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {activeFilters.map((filter) => (
            <Badge
              key={filter.id}
              variant="secondary"
              className="flex items-center gap-2 px-2 py-1"
            >
              <span className="text-xs">{filter.label}</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => removeFilter(filter.id)}
                className="h-4 w-4 p-0 hover:bg-transparent"
              >
                <X className="h-3 w-3" />
              </Button>
            </Badge>
          ))}
        </div>
      )}

      {/* Advanced Filter Panel */}
      {showAdvanced && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">Advanced Filters</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Status Filter */}
              <div className="space-y-2">
                <Label>Status</Label>
                <Select
                  onValueChange={(value) => {
                    const newFilter: AdvancedFilter = {
                      id: 'status-filter',
                      type: 'select',
                      field: 'status',
                      operator: 'equals',
                      value,
                      label: `Status: ${STATUS_OPTIONS.find(s => s.value === value)?.label || value}`
                    };
                    const newFilters = activeFilters.filter(f => f.field !== 'status');
                    if (value !== 'all') {
                      newFilters.push(newFilter);
                    }
                    setActiveFilters(newFilters);
                    onFiltersChange(newFilters);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Statuses</SelectItem>
                    {STATUS_OPTIONS.map(status => (
                      <SelectItem key={status.value} value={status.value}>
                        {status.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Priority Filter */}
              <div className="space-y-2">
                <Label>Priority</Label>
                <Select
                  onValueChange={(value) => {
                    const newFilter: AdvancedFilter = {
                      id: 'priority-filter',
                      type: 'select',
                      field: 'priority',
                      operator: 'equals',
                      value,
                      label: `Priority: ${PRIORITY_OPTIONS.find(p => p.value === value)?.label || value}`
                    };
                    const newFilters = activeFilters.filter(f => f.field !== 'priority');
                    if (value !== 'all') {
                      newFilters.push(newFilter);
                    }
                    setActiveFilters(newFilters);
                    onFiltersChange(newFilters);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select priority" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Priorities</SelectItem>
                    {PRIORITY_OPTIONS.map(priority => (
                      <SelectItem key={priority.value} value={priority.value}>
                        {priority.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Date Range Filter */}
              <div className="space-y-2">
                <Label>Created Date</Label>
                <Select
                  onValueChange={(value) => {
                    if (value === 'all') {
                      const newFilters = activeFilters.filter(f => f.field !== 'created_at');
                      setActiveFilters(newFilters);
                      onFiltersChange(newFilters);
                      return;
                    }

                    const now = new Date();
                    let fromDate: Date;

                    switch (value) {
                      case 'today':
                        fromDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
                        break;
                      case 'week':
                        fromDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
                        break;
                      case 'month':
                        fromDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
                        break;
                      default:
                        fromDate = new Date(0);
                    }

                    const newFilter: AdvancedFilter = {
                      id: 'date-filter',
                      type: 'daterange',
                      field: 'created_at',
                      operator: 'gte',
                      value: fromDate,
                      label: `Created: ${value === 'today' ? 'Today' : value === 'week' ? 'Last 7 days' : 'Last 30 days'}`
                    };
                    
                    const newFilters = activeFilters.filter(f => f.field !== 'created_at');
                    newFilters.push(newFilter);
                    setActiveFilters(newFilters);
                    onFiltersChange(newFilters);
                  }}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select date range" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Time</SelectItem>
                    <SelectItem value="today">Today</SelectItem>
                    <SelectItem value="week">Last 7 days</SelectItem>
                    <SelectItem value="month">Last 30 days</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Results Summary */}
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {activeFilters.length > 0 && (
            <>Filtered results • </>
          )}
          {totalCount} total tickets
        </span>
        
        {activeFilters.length > 0 && (
          <Button variant="ghost" size="sm" onClick={clearAllFilters}>
            Clear all filters
          </Button>
        )}
      </div>
    </div>
  );
};
