import React, { useState, useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Separator } from '@/components/ui/separator';
import { 
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuLabel
} from '@/components/ui/dropdown-menu';
import { 
  Columns, 
  ChevronDown, 
  Eye, 
  EyeOff,
  SortAsc,
  SortDesc,
  ArrowUpDown,
  RotateCcw,
  Save,
  ChevronUp,
  ChevronDown as MoveDown
} from 'lucide-react';
import { cn } from '@/lib/utils';

export interface ColumnConfig {
  id: string;
  label: string;
  field: string;
  visible: boolean;
  sortable: boolean;
  width?: number;
  sticky?: boolean;
}

export interface SortConfig {
  field: string;
  direction: 'asc' | 'desc';
}

interface ColumnManagerProps {
  columns: ColumnConfig[];
  onColumnsChange: (columns: ColumnConfig[]) => void;
  sortConfig: SortConfig[];
  onSortChange: (sortConfig: SortConfig[]) => void;
  onSavePreset?: (name: string, config: { columns: ColumnConfig[]; sort: SortConfig[] }) => void;
  className?: string;
}

export const ColumnManager: React.FC<ColumnManagerProps> = ({
  columns,
  onColumnsChange,
  sortConfig,
  onSortChange,
  onSavePreset,
  className
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [presetName, setPresetName] = useState('');

  // Default column configuration
  const defaultColumns: ColumnConfig[] = [
    { id: 'id', label: 'ID', field: 'id', visible: true, sortable: true, width: 100 },
    { id: 'title', label: 'Title', field: 'title', visible: true, sortable: true, width: 300 },
    { id: 'status', label: 'Status', field: 'status', visible: true, sortable: true, width: 120 },
    { id: 'priority', label: 'Priority', field: 'priority', visible: true, sortable: true, width: 100 },
    { id: 'assignee', label: 'Assignee', field: 'assignee_name', visible: true, sortable: true, width: 150 },
    { id: 'created', label: 'Created', field: 'created_at', visible: true, sortable: true, width: 120 },
    { id: 'updated', label: 'Updated', field: 'updated_at', visible: false, sortable: true, width: 120 },
    { id: 'due_date', label: 'Due Date', field: 'due_date', visible: true, sortable: true, width: 120 },
    { id: 'category', label: 'Category', field: 'category', visible: false, sortable: true, width: 120 },
    { id: 'created_by', label: 'Created By', field: 'created_by_name', visible: false, sortable: true, width: 150 }
  ];

  const filteredColumns = useMemo(() => {
    return columns.filter(col => 
      col.label.toLowerCase().includes(searchTerm.toLowerCase()) ||
      col.field.toLowerCase().includes(searchTerm.toLowerCase())
    );
  }, [columns, searchTerm]);

  const visibleColumns = useMemo(() => columns.filter(col => col.visible), [columns]);

  const handleColumnVisibilityChange = (columnId: string, visible: boolean) => {
    const updatedColumns = columns.map(col => 
      col.id === columnId ? { ...col, visible } : col
    );
    onColumnsChange(updatedColumns);
  };

  const handleColumnReorder = (fromIndex: number, toIndex: number) => {
    if (toIndex < 0 || toIndex >= columns.length) return;
    
    const reorderedColumns = Array.from(columns);
    const [reorderedItem] = reorderedColumns.splice(fromIndex, 1);
    reorderedColumns.splice(toIndex, 0, reorderedItem);

    onColumnsChange(reorderedColumns);
  };

  const handleSort = (field: string) => {
    const existingSort = sortConfig.find(s => s.field === field);
    
    if (existingSort) {
      if (existingSort.direction === 'asc') {
        // Change to desc
        onSortChange(sortConfig.map(s => 
          s.field === field ? { ...s, direction: 'desc' } : s
        ));
      } else {
        // Remove sort
        onSortChange(sortConfig.filter(s => s.field !== field));
      }
    } else {
      // Add new sort
      onSortChange([...sortConfig, { field, direction: 'asc' }]);
    }
  };

  const resetToDefaults = () => {
    onColumnsChange(defaultColumns);
    onSortChange([]);
  };

  const showAllColumns = () => {
    onColumnsChange(columns.map(col => ({ ...col, visible: true })));
  };

  const hideAllColumns = () => {
    // Keep at least one column visible
    onColumnsChange(columns.map((col, index) => ({ 
      ...col, 
      visible: index === 0 
    })));
  };

  const getSortIcon = (field: string) => {
    const sort = sortConfig.find(s => s.field === field);
    if (!sort) return <ArrowUpDown className="h-3 w-3 text-muted-foreground" />;
    return sort.direction === 'asc' 
      ? <SortAsc className="h-3 w-3 text-primary" />
      : <SortDesc className="h-3 w-3 text-primary" />;
  };

  const getSortOrder = (field: string) => {
    const index = sortConfig.findIndex(s => s.field === field);
    return index >= 0 ? index + 1 : null;
  };

  return (
    <DropdownMenu open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className={cn("flex items-center gap-2", className)}
          title={`${visibleColumns.length} of ${columns.length} columns shown${sortConfig.length > 0 ? `, sorted by ${sortConfig.length} ${sortConfig.length === 1 ? 'column' : 'columns'}` : ''}`}
        >
          <Columns className="h-4 w-4" />
          Columns ({visibleColumns.length}/{columns.length})
          <ChevronDown className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-80" align="end">
        <DropdownMenuLabel className="flex items-center justify-between">
          <span>Column Management</span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={resetToDefaults}
              className="h-6 px-2 text-xs"
            >
              <RotateCcw className="h-3 w-3 mr-1" />
              Reset
            </Button>
          </div>
        </DropdownMenuLabel>
        
        <div className="p-2 space-y-3">
          {/* Search */}
          <Input
            placeholder="Search columns..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="h-8"
          />

          {/* Quick Actions */}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={showAllColumns} className="h-7 text-xs">
              <Eye className="h-3 w-3 mr-1" />
              Show All
            </Button>
            <Button variant="outline" size="sm" onClick={hideAllColumns} className="h-7 text-xs">
              <EyeOff className="h-3 w-3 mr-1" />
              Hide All
            </Button>
          </div>

          <Separator />

          {/* Column List */}
          <div className="max-h-64 overflow-y-auto">
            <div className="space-y-1">
              {filteredColumns.map((column, index) => {
                const sortOrder = getSortOrder(column.field);
                return (
                  <div
                    key={column.id}
                    className="flex items-center gap-2 p-2 rounded-md border hover:bg-muted/50 transition-colors"
                  >
                    {/* Reorder Controls */}
                    <div className="flex flex-col">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleColumnReorder(index, index - 1)}
                        disabled={index === 0}
                        className="h-4 w-4 p-0"
                      >
                        <ChevronUp className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleColumnReorder(index, index + 1)}
                        disabled={index === filteredColumns.length - 1}
                        className="h-4 w-4 p-0"
                      >
                        <MoveDown className="h-3 w-3" />
                      </Button>
                    </div>
                    
                    <Checkbox
                      checked={column.visible}
                      onCheckedChange={(checked) => 
                        handleColumnVisibilityChange(column.id, checked as boolean)
                      }
                    />
                    
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium truncate">
                          {column.label}
                        </span>
                        {sortOrder && (
                          <Badge variant="outline" className="h-4 px-1 text-xs">
                            {sortOrder}
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground truncate">
                        {column.field}
                      </p>
                    </div>
                    
                    {column.sortable && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleSort(column.field)}
                        className="h-6 w-6 p-0"
                        title="Click to sort"
                      >
                        {getSortIcon(column.field)}
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Sort Summary */}
          {sortConfig.length > 0 && (
            <>
              <Separator />
              <div>
                <Label className="text-xs font-medium">Active Sorting</Label>
                <div className="mt-1 space-y-1">
                  {sortConfig.map((sort, index) => {
                    const column = columns.find(col => col.field === sort.field);
                    return (
                      <div key={sort.field} className="flex items-center justify-between text-xs">
                        <span>
                          {index + 1}. {column?.label || sort.field}
                        </span>
                        <div className="flex items-center gap-1">
                          {sort.direction === 'asc' ? (
                            <SortAsc className="h-3 w-3" />
                          ) : (
                            <SortDesc className="h-3 w-3" />
                          )}
                          <span className="capitalize">{sort.direction}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {/* Save Preset */}
          {onSavePreset && (
            <>
              <Separator />
              <div className="space-y-2">
                <Label className="text-xs font-medium">Save as Preset</Label>
                <div className="flex gap-2">
                  <Input
                    placeholder="Preset name..."
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    className="h-7 text-xs"
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (presetName.trim()) {
                        onSavePreset(presetName.trim(), { columns, sort: sortConfig });
                        setPresetName('');
                      }
                    }}
                    disabled={!presetName.trim()}
                    className="h-7 px-2"
                  >
                    <Save className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
