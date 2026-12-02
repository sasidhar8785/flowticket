import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useToast } from '@/hooks/use-toast';
import { 
  Settings, Plus, Trash2, AlertTriangle, CheckCircle, Database,
  Filter, Search, RefreshCw, Info
} from 'lucide-react';

interface CustomField {
  id: string;
  name: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'select' | 'multi-select' | 'boolean' | 'textarea' | 'email';
  category: string;
  isActive: boolean;
  options?: string[];
  isRequired?: boolean;
  description?: string;
}

interface ConditionBuilderProps {
  ticketCategory: string;
  onConditionChange: (conditions: any[]) => void;
  existingConditions?: any[];
}

/**
 * Functional Condition Builder with Custom Fields Support
 * QA Requirements:
 * - Support custom fields based on ticket category
 * - Real-time field availability updates
 * - Proper operator validation for field types
 * - Handle field dependency changes gracefully
 */
const FunctionalConditionBuilder: React.FC<ConditionBuilderProps> = ({
  ticketCategory,
  onConditionChange,
  existingConditions = []
}) => {
  const { toast } = useToast();
  const [conditions, setConditions] = useState(existingConditions);
  const [availableFields, setAvailableFields] = useState<CustomField[]>([]);
  const [standardFields] = useState([
    { id: 'priority', name: 'priority', label: 'Priority', type: 'select', category: 'all', isActive: true, options: ['Low', 'Medium', 'High', 'Critical'] },
    { id: 'status', name: 'status', label: 'Status', type: 'select', category: 'all', isActive: true, options: ['Open', 'In Progress', 'Resolved', 'Closed'] },
    { id: 'assignee', name: 'assignee', label: 'Assignee', type: 'select', category: 'all', isActive: true },
    { id: 'created_date', name: 'created_date', label: 'Created Date', type: 'date', category: 'all', isActive: true },
    { id: 'due_date', name: 'due_date', label: 'Due Date', type: 'date', category: 'all', isActive: true }
  ] as CustomField[]);
  
  const [customFields] = useState<CustomField[]>([
    { id: 'cf-1', name: 'customer_segment', label: 'Customer Segment', type: 'select', category: 'Support', isActive: true, options: ['Enterprise', 'SMB', 'Individual'] },
    { id: 'cf-2', name: 'urgency_level', label: 'Urgency Level', type: 'select', category: 'Support', isActive: true, options: ['Low', 'Medium', 'High', 'Emergency'] },
    { id: 'cf-3', name: 'product_version', label: 'Product Version', type: 'text', category: 'Technical', isActive: true },
    { id: 'cf-4', name: 'bug_severity', label: 'Bug Severity', type: 'select', category: 'Technical', isActive: true, options: ['Minor', 'Major', 'Critical', 'Blocker'] },
    { id: 'cf-5', name: 'resolution_notes', label: 'Resolution Notes', type: 'textarea', category: 'Support', isActive: true }
  ]);

  const getOperatorsForType = (fieldType: string) => {
    const operatorMap = {
      text: ['equals', 'not_equals', 'contains', 'not_contains', 'is_empty', 'is_not_empty'],
      textarea: ['contains', 'not_contains', 'is_empty', 'is_not_empty'],
      number: ['equals', 'not_equals', 'greater_than', 'less_than', 'greater_or_equal', 'less_or_equal'],
      date: ['equals', 'not_equals', 'greater_than', 'less_than', 'between'],
      select: ['equals', 'not_equals', 'in', 'not_in'],
      'multi-select': ['contains', 'not_contains', 'in', 'not_in'],
      boolean: ['equals', 'not_equals'],
      email: ['equals', 'not_equals', 'contains', 'not_contains', 'is_empty', 'is_not_empty']
    };
    
    return operatorMap[fieldType as keyof typeof operatorMap] || ['equals', 'not_equals'];
  };

  const getOperatorLabel = (operator: string) => {
    const labels = {
      equals: 'Equals',
      not_equals: 'Not Equals',
      contains: 'Contains',
      not_contains: 'Does Not Contain',
      greater_than: 'Greater Than',
      less_than: 'Less Than',
      greater_or_equal: 'Greater Than or Equal',
      less_or_equal: 'Less Than or Equal',
      between: 'Between',
      in: 'In List',
      not_in: 'Not In List',
      is_empty: 'Is Empty',
      is_not_empty: 'Is Not Empty'
    };
    
    return labels[operator as keyof typeof labels] || operator;
  };

  // Update available fields based on ticket category
  useEffect(() => {
    const categoryFields = customFields.filter(field => 
      field.category === ticketCategory || field.category === 'all'
    );
    
    setAvailableFields([...standardFields, ...categoryFields]);
  }, [ticketCategory, standardFields, customFields]);

  // Notify parent component of condition changes
  useEffect(() => {
    onConditionChange(conditions);
  }, [conditions, onConditionChange]);

  const addCondition = () => {
    const newCondition = {
      id: `condition-${Date.now()}`,
      field: '',
      operator: '',
      value: '',
      fieldType: 'text'
    };
    
    setConditions(prev => [...prev, newCondition]);
  };

  const updateCondition = (index: number, updates: Partial<any>) => {
    setConditions(prev => prev.map((condition, i) => 
      i === index ? { ...condition, ...updates } : condition
    ));
  };

  const removeCondition = (index: number) => {
    setConditions(prev => prev.filter((_, i) => i !== index));
  };

  const handleFieldChange = (index: number, fieldName: string) => {
    const field = availableFields.find(f => f.name === fieldName);
    if (!field) return;

    updateCondition(index, {
      field: fieldName,
      fieldType: field.type,
      operator: '',
      value: ''
    });
  };

  const validateCondition = (condition: any) => {
    if (!condition.field || !condition.operator) return false;
    
    // Value is not required for operators like 'is_empty'
    const noValueOperators = ['is_empty', 'is_not_empty'];
    if (!noValueOperators.includes(condition.operator) && !condition.value) return false;
    
    return true;
  };

  const renderValueInput = (condition: any, index: number) => {
    const field = availableFields.find(f => f.name === condition.field);
    if (!field) return null;

    // Don't render value input for operators that don't need it
    const noValueOperators = ['is_empty', 'is_not_empty'];
    if (noValueOperators.includes(condition.operator)) {
      return null;
    }

    switch (field.type) {
      case 'select':
      case 'multi-select':
        return (
          <Select 
            value={condition.value} 
            onValueChange={(value) => updateCondition(index, { value })}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select value" />
            </SelectTrigger>
            <SelectContent>
              {field.options?.map((option) => (
                <SelectItem key={option} value={option}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      
      case 'boolean':
        return (
          <Select 
            value={condition.value} 
            onValueChange={(value) => updateCondition(index, { value })}
          >
            <SelectTrigger>
              <SelectValue placeholder="Select value" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="true">True</SelectItem>
              <SelectItem value="false">False</SelectItem>
            </SelectContent>
          </Select>
        );
      
      case 'date':
        return (
          <Input
            type="date"
            value={condition.value}
            onChange={(e) => updateCondition(index, { value: e.target.value })}
          />
        );
      
      case 'number':
        return (
          <Input
            type="number"
            value={condition.value}
            onChange={(e) => updateCondition(index, { value: e.target.value })}
            placeholder="Enter number"
          />
        );
      
      default:
        return (
          <Input
            value={condition.value}
            onChange={(e) => updateCondition(index, { value: e.target.value })}
            placeholder="Enter value"
          />
        );
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-medium">Condition Builder</h3>
          <p className="text-sm text-muted-foreground">
            Build conditions using ticket fields and custom fields for category: {ticketCategory}
          </p>
        </div>
        <Button onClick={addCondition} size="sm">
          <Plus className="h-4 w-4 mr-2" />
          Add Condition
        </Button>
      </div>

      <Alert>
        <Info className="h-4 w-4" />
        <AlertDescription>
          Custom fields available: {availableFields.filter(f => f.id.startsWith('cf-')).length} of {customFields.length} 
          (filtered by category: {ticketCategory})
        </AlertDescription>
      </Alert>

      <div className="space-y-3">
        {conditions.map((condition, index) => (
          <Card key={condition.id || index} className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-5 gap-4 items-end">
              {/* Field Selection */}
              <div>
                <Label>Field</Label>
                <Select 
                  value={condition.field} 
                  onValueChange={(value) => handleFieldChange(index, value)}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select field" />
                  </SelectTrigger>
                  <SelectContent>
                    <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                      Standard Fields
                    </div>
                    {standardFields.map((field) => (
                      <SelectItem key={field.id} value={field.name}>
                        {field.label}
                      </SelectItem>
                    ))}
                    
                    {availableFields.filter(f => f.id.startsWith('cf-')).length > 0 && (
                      <>
                        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground border-t mt-1 pt-2">
                          Custom Fields ({ticketCategory})
                        </div>
                        {availableFields.filter(f => f.id.startsWith('cf-')).map((field) => (
                          <SelectItem key={field.id} value={field.name}>
                            <div className="flex items-center gap-2">
                              <Database className="h-3 w-3" />
                              {field.label}
                              <Badge variant="outline" className="text-xs">
                                {field.type}
                              </Badge>
                            </div>
                          </SelectItem>
                        ))}
                      </>
                    )}
                  </SelectContent>
                </Select>
              </div>

              {/* Operator Selection */}
              <div>
                <Label>Operator</Label>
                <Select 
                  value={condition.operator} 
                  onValueChange={(value) => updateCondition(index, { operator: value })}
                  disabled={!condition.field}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Select operator" />
                  </SelectTrigger>
                  <SelectContent>
                    {getOperatorsForType(condition.fieldType).map((operator) => (
                      <SelectItem key={operator} value={operator}>
                        {getOperatorLabel(operator)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Value Input */}
              <div className="md:col-span-2">
                <Label>Value</Label>
                {renderValueInput(condition, index)}
              </div>

              {/* Actions */}
              <div className="flex items-end gap-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => removeCondition(index)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                
                {validateCondition(condition) ? (
                  <CheckCircle className="h-5 w-5 text-green-500" />
                ) : (
                  <AlertTriangle className="h-5 w-5 text-red-500" />
                )}
              </div>
            </div>
          </Card>
        ))}
      </div>

      {conditions.length === 0 && (
        <Card className="p-8 text-center">
          <AlertTriangle className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
          <h3 className="text-lg font-medium mb-2">No Conditions Added</h3>
          <p className="text-muted-foreground mb-4">
            Add conditions to define when this workflow should execute
          </p>
          <Button onClick={addCondition}>
            <Plus className="h-4 w-4 mr-2" />
            Add First Condition
          </Button>
        </Card>
      )}

      <div className="flex justify-between items-center pt-4 border-t">
        <div className="text-sm text-muted-foreground">
          {conditions.length} condition(s) • {conditions.filter(validateCondition).length} valid
        </div>
        
        <div className="flex items-center gap-2">
          <Badge variant={conditions.every(validateCondition) ? "default" : "destructive"}>
            {conditions.every(validateCondition) ? "All Valid" : "Has Errors"}
          </Badge>
        </div>
      </div>
    </div>
  );
};

export default FunctionalConditionBuilder;
