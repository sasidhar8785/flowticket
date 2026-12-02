import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertTriangle, Clock } from 'lucide-react';
import { apiClient } from '@/lib/api-client';

interface PriorityLevel {
  id: string;
  name: string;
  level: number;
  color: string;
  slaHours: number;
}

interface PriorityLevelSelectorProps {
  currentPriority?: string;
  ticketCategory?: string;
  onPriorityChange?: (priorityId: string, priority: PriorityLevel) => void;
  readOnly?: boolean;
  showSLA?: boolean;
}

export const PriorityLevelSelector: React.FC<PriorityLevelSelectorProps> = ({
  currentPriority = 'medium',
  ticketCategory,
  onPriorityChange,
  readOnly = false,
  showSLA = true
}) => {
  const [priorities, setPriorities] = useState<PriorityLevel[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load priority levels configuration
  useEffect(() => {
    const loadPriorities = async () => {
      try {
        setLoading(true);
        setError(null); // Clear any previous errors
        
        const categoryParam = ticketCategory ? `?category=${encodeURIComponent(ticketCategory)}` : '';
        // apiClient unwraps the {success, data} envelope; tolerate both shapes.
        const raw = await apiClient.request<PriorityLevel[] | { data?: PriorityLevel[] }>(`/api/configurations/priority-levels${categoryParam}`);
        const loaded = Array.isArray(raw) ? raw : raw?.data;

        if (Array.isArray(loaded)) {
          // Sort priorities by level (ascending)
          const sortedPriorities = [...loaded].sort((a: PriorityLevel, b: PriorityLevel) => a.level - b.level);
          setPriorities(sortedPriorities);
          setLoading(false);
          return; // Successfully loaded, exit early
        }
        
        // If data is not in expected format, fall through to fallback
        console.warn('API returned unexpected format, using fallback priorities');
      } catch (err) {
        console.warn('API unavailable, using fallback priorities:', err.message);
      }
      
      // Fallback to default priorities (used for both API errors and invalid responses)
      const defaultPriorities: PriorityLevel[] = [
        { id: 'low', name: 'Low', level: 1, color: '#10b981', slaHours: 72 },
        { id: 'medium', name: 'Medium', level: 2, color: '#f59e0b', slaHours: 24 },
        { id: 'high', name: 'High', level: 3, color: '#ef4444', slaHours: 8 },
        { id: 'critical', name: 'Critical', level: 4, color: '#dc2626', slaHours: 2 }
      ];
      setPriorities(defaultPriorities);
      setError('Using default priorities (API unavailable)');
      setLoading(false);
    };

    loadPriorities();
  }, [ticketCategory]);

  const handlePriorityChange = (priorityId: string) => {
    if (readOnly) return;

    const priority = priorities.find(p => p.id === priorityId);
    if (priority) {
      onPriorityChange?.(priorityId, priority);
    }
  };

  const getCurrentPriority = () => {
    return priorities.find(p => p.id === currentPriority);
  };

  const formatSLATime = (hours: number) => {
    if (hours < 24) {
      return `${hours}h`;
    } else {
      const days = Math.floor(hours / 24);
      const remainingHours = hours % 24;
      return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
    }
  };

  const getPriorityIcon = (level: number) => {
    if (level >= 4) return AlertTriangle; // Critical/High
    return Clock; // Medium/Low
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center space-x-2">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-600"></div>
            <span className="text-sm text-muted-foreground">Loading priorities...</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error || priorities.length === 0) {
    return (
      <Card>
        <CardContent className="p-4">
          <div className="flex items-center space-x-2 text-red-600">
            <AlertTriangle className="h-4 w-4" />
            <span className="text-sm">{error || 'No priorities available'}</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  const currentPriorityData = getCurrentPriority();

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-sm font-medium">Priority Level</CardTitle>
        {showSLA && currentPriorityData && (
          <div className="text-xs text-muted-foreground">
            SLA: {formatSLATime(currentPriorityData.slaHours)}
          </div>
        )}
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {/* Current Priority Display */}
          {currentPriorityData && (
            <div className="flex items-center space-x-3">
              <div className="flex items-center space-x-2">
                {React.createElement(getPriorityIcon(currentPriorityData.level), {
                  className: "h-4 w-4",
                  style: { color: currentPriorityData.color }
                })}
                <Badge 
                  variant="outline" 
                  style={{ 
                    borderColor: currentPriorityData.color,
                    color: currentPriorityData.color,
                    backgroundColor: `${currentPriorityData.color}10`
                  }}
                >
                  {currentPriorityData.name}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  Level {currentPriorityData.level}
                </span>
              </div>
            </div>
          )}

          {/* Priority Change Selector */}
          {!readOnly && (
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-2 block">
                Change Priority
              </label>
              <Select value={currentPriority} onValueChange={handlePriorityChange}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select priority..." />
                </SelectTrigger>
                <SelectContent>
                  {priorities.filter(priority => priority.id && priority.name).map((priority) => {
                    const PriorityIcon = getPriorityIcon(priority.level);
                    
                    return (
                      <SelectItem key={priority.id} value={priority.id}>
                        <div className="flex items-center justify-between w-full">
                          <div className="flex items-center space-x-2">
                            <PriorityIcon 
                              className="h-3 w-3" 
                              style={{ color: priority.color }} 
                            />
                            <span>{priority.name}</span>
                            <span className="text-xs text-muted-foreground">
                              (Level {priority.level})
                            </span>
                          </div>
                          {showSLA && (
                            <span className="text-xs text-muted-foreground ml-2">
                              SLA: {formatSLATime(priority.slaHours)}
                            </span>
                          )}
                        </div>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Priority Scale Reference */}
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-2 block">
              Priority Scale
            </label>
            <div className="space-y-1">
              {priorities.map((priority) => {
                const PriorityIcon = getPriorityIcon(priority.level);
                const isCurrent = priority.id === currentPriority;
                
                return (
                  <div 
                    key={priority.id}
                    className={`flex items-center justify-between p-2 rounded text-xs ${
                      isCurrent ? 'bg-blue-50 border border-blue-200' : 'bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center space-x-2">
                      <PriorityIcon 
                        className="h-3 w-3" 
                        style={{ color: priority.color }} 
                      />
                      <span className="font-medium">{priority.name}</span>
                      <span className="text-muted-foreground">Level {priority.level}</span>
                    </div>
                    {showSLA && (
                      <div className="flex items-center space-x-1 text-muted-foreground">
                        <Clock className="h-3 w-3" />
                        <span>{formatSLATime(priority.slaHours)}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

export default PriorityLevelSelector;
