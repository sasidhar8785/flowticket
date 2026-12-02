import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Plus, X, Settings, Save, Download, Upload } from 'lucide-react';

interface CustomField {
  id: string;
  name: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'select' | 'multiselect' | 'textarea' | 'checkbox' | 'user' | 'file';
  category: 'ticket' | 'user' | 'organization' | 'custom';
  required: boolean;
  description?: string;
  options?: string[];
  validation?: {
    min?: number;
    max?: number;
    pattern?: string;
    message?: string;
  };
  defaultValue?: any;
  isActive: boolean;
}

interface CustomFieldsConfigProps {
  onFieldsUpdate?: (fields: CustomField[]) => void;
  existingFields?: CustomField[];
}

const CustomFieldsConfig: React.FC<CustomFieldsConfigProps> = ({ 
  onFieldsUpdate, 
  existingFields = [] 
}) => {
  const [fields, setFields] = useState<CustomField[]>(existingFields);
  const [editingField, setEditingField] = useState<CustomField | null>(null);
  const [isNewField, setIsNewField] = useState(false);

  // Default custom fields for enterprise
  const defaultFields: CustomField[] = [
    {
      id: 'customer_tier',
      name: 'customer_tier',
      label: 'Customer Tier',
      type: 'select',
      category: 'custom',
      required: false,
      options: ['Enterprise', 'Premium', 'Standard', 'Basic'],
      isActive: true
    },
    {
      id: 'business_impact',
      name: 'business_impact',
      label: 'Business Impact',
      type: 'select',
      category: 'custom',
      required: false,
      options: ['Critical', 'High', 'Medium', 'Low'],
      isActive: true
    },
    {
      id: 'environment',
      name: 'environment',
      label: 'Environment',
      type: 'select',
      category: 'custom',
      required: false,
      options: ['Production', 'Staging', 'Development', 'Testing'],
      isActive: true
    },
    {
      id: 'product_area',
      name: 'product_area',
      label: 'Product Area',
      type: 'select',
      category: 'custom',
      required: false,
      options: ['Frontend', 'Backend', 'Database', 'Infrastructure', 'Security'],
      isActive: true
    },
    {
      id: 'sla_tier',
      name: 'sla_tier',
      label: 'SLA Tier',
      type: 'select',
      category: 'custom',
      required: false,
      options: ['24/7', 'Business Hours', 'Best Effort'],
      isActive: true
    },
    {
      id: 'estimated_effort',
      name: 'estimated_effort',
      label: 'Estimated Effort (hours)',
      type: 'number',
      category: 'custom',
      required: false,
      validation: { min: 0, max: 1000 },
      isActive: true
    }
  ];

  useEffect(() => {
    if (fields.length === 0) {
      setFields(defaultFields);
      onFieldsUpdate?.(defaultFields);
    }
  }, []);

  const handleFieldSave = () => {
    if (!editingField) return;

    let updatedFields;
    if (isNewField) {
      updatedFields = [...fields, { ...editingField, id: `custom_${Date.now()}` }];
    } else {
      updatedFields = fields.map(f => f.id === editingField.id ? editingField : f);
    }

    setFields(updatedFields);
    onFieldsUpdate?.(updatedFields);
    setEditingField(null);
    setIsNewField(false);
  };

  const handleFieldDelete = (fieldId: string) => {
    const updatedFields = fields.filter(f => f.id !== fieldId);
    setFields(updatedFields);
    onFieldsUpdate?.(updatedFields);
  };

  const handleNewField = () => {
    setEditingField({
      id: '',
      name: '',
      label: '',
      type: 'text',
      category: 'custom',
      required: false,
      isActive: true
    });
    setIsNewField(true);
  };

  const exportFields = () => {
    const dataStr = JSON.stringify(fields, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'custom_fields_config.json';
    link.click();
  };

  const importFields = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const importedFields = JSON.parse(e.target?.result as string);
        setFields(importedFields);
        onFieldsUpdate?.(importedFields);
      } catch (error) {
        console.error('Error importing fields:', error);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span>Custom Fields Configuration</span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={exportFields}>
                <Download className="w-4 h-4 mr-2" />
                Export
              </Button>
              <Button variant="outline" size="sm" onClick={() => document.getElementById('import-file')?.click()}>
                <Upload className="w-4 h-4 mr-2" />
                Import
              </Button>
              <input
                id="import-file"
                type="file"
                accept=".json"
                onChange={importFields}
                className="hidden"
              />
              <Button onClick={handleNewField}>
                <Plus className="w-4 h-4 mr-2" />
                Add Field
              </Button>
            </div>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Tabs defaultValue="active">
            <TabsList>
              <TabsTrigger value="active">Active Fields ({fields.filter(f => f.isActive).length})</TabsTrigger>
              <TabsTrigger value="all">All Fields ({fields.length})</TabsTrigger>
              <TabsTrigger value="categories">By Category</TabsTrigger>
            </TabsList>

            <TabsContent value="active" className="space-y-4">
              <div className="grid gap-4">
                {fields.filter(f => f.isActive).map(field => (
                  <Card key={field.id} className="p-4">
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-2">
                          <h4 className="font-medium">{field.label}</h4>
                          <Badge variant="secondary">{field.type}</Badge>
                          {field.required && <Badge variant="destructive">Required</Badge>}
                        </div>
                        <p className="text-sm text-gray-600 mb-2">
                          Field Name: <code className="bg-gray-100 px-1 rounded">{field.name}</code>
                        </p>
                        {field.description && (
                          <p className="text-sm text-gray-500 mb-2">{field.description}</p>
                        )}
                        {field.options && (
                          <div className="flex flex-wrap gap-1">
                            {field.options.map(option => (
                              <Badge key={option} variant="outline" className="text-xs">
                                {option}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <Button 
                          variant="outline" 
                          size="sm"
                          onClick={() => setEditingField(field)}
                        >
                          <Settings className="w-4 h-4" />
                        </Button>
                        <Button 
                          variant="outline" 
                          size="sm"
                          onClick={() => handleFieldDelete(field.id)}
                          className="text-red-600 hover:text-red-700"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </TabsContent>

            <TabsContent value="all" className="space-y-4">
              <div className="grid gap-4">
                {fields.map(field => (
                  <Card key={field.id} className={`p-4 ${!field.isActive ? 'opacity-50' : ''}`}>
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-2">
                          <h4 className="font-medium">{field.label}</h4>
                          <Badge variant="secondary">{field.type}</Badge>
                          <Badge variant={field.isActive ? 'default' : 'secondary'}>
                            {field.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>
                        <p className="text-sm text-gray-600">
                          Field Name: <code className="bg-gray-100 px-1 rounded">{field.name}</code>
                        </p>
                      </div>
                      <div className="flex gap-2">
                        <Button 
                          variant="outline" 
                          size="sm"
                          onClick={() => setEditingField(field)}
                        >
                          <Settings className="w-4 h-4" />
                        </Button>
                        <Button 
                          variant="outline" 
                          size="sm"
                          onClick={() => handleFieldDelete(field.id)}
                          className="text-red-600 hover:text-red-700"
                        >
                          <X className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            </TabsContent>

            <TabsContent value="categories" className="space-y-4">
              {['ticket', 'custom', 'user', 'organization'].map(category => {
                const categoryFields = fields.filter(f => f.category === category);
                if (categoryFields.length === 0) return null;

                return (
                  <Card key={category} className="p-4">
                    <h3 className="font-medium mb-3 capitalize">{category} Fields ({categoryFields.length})</h3>
                    <div className="space-y-2">
                      {categoryFields.map(field => (
                        <div key={field.id} className="flex items-center justify-between py-2 border-b last:border-b-0">
                          <div>
                            <span className="font-medium">{field.label}</span>
                            <span className="text-sm text-gray-500 ml-2">({field.type})</span>
                          </div>
                          <Badge variant={field.isActive ? 'default' : 'secondary'}>
                            {field.isActive ? 'Active' : 'Inactive'}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </Card>
                );
              })}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {/* Field Editor Modal */}
      {editingField && (
        <Card className="fixed inset-4 z-50 bg-white shadow-lg overflow-auto">
          <CardHeader>
            <CardTitle>
              {isNewField ? 'Create New Field' : 'Edit Field'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="field-name">Field Name</Label>
                <Input
                  id="field-name"
                  value={editingField.name}
                  onChange={(e) => setEditingField({ ...editingField, name: e.target.value })}
                  placeholder="field_name"
                />
              </div>
              <div>
                <Label htmlFor="field-label">Display Label</Label>
                <Input
                  id="field-label"
                  value={editingField.label}
                  onChange={(e) => setEditingField({ ...editingField, label: e.target.value })}
                  placeholder="Field Label"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="field-type">Field Type</Label>
                <Select 
                  value={editingField.type} 
                  onValueChange={(value: any) => setEditingField({ ...editingField, type: value })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="text">Text</SelectItem>
                    <SelectItem value="textarea">Textarea</SelectItem>
                    <SelectItem value="number">Number</SelectItem>
                    <SelectItem value="date">Date</SelectItem>
                    <SelectItem value="select">Select</SelectItem>
                    <SelectItem value="multiselect">Multi-Select</SelectItem>
                    <SelectItem value="checkbox">Checkbox</SelectItem>
                    <SelectItem value="user">User</SelectItem>
                    <SelectItem value="file">File</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="field-category">Category</Label>
                <Select 
                  value={editingField.category} 
                  onValueChange={(value: any) => setEditingField({ ...editingField, category: value })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ticket">Ticket</SelectItem>
                    <SelectItem value="custom">Custom</SelectItem>
                    <SelectItem value="user">User</SelectItem>
                    <SelectItem value="organization">Organization</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {(editingField.type === 'select' || editingField.type === 'multiselect') && (
              <div>
                <Label>Options (one per line)</Label>
                <Textarea
                  value={editingField.options?.join('\n') || ''}
                  onChange={(e) => setEditingField({ 
                    ...editingField, 
                    options: e.target.value.split('\n').filter(opt => opt.trim()) 
                  })}
                  placeholder="Option 1&#10;Option 2&#10;Option 3"
                  rows={4}
                />
              </div>
            )}

            <div>
              <Label htmlFor="field-description">Description</Label>
              <Textarea
                id="field-description"
                value={editingField.description || ''}
                onChange={(e) => setEditingField({ ...editingField, description: e.target.value })}
                placeholder="Field description..."
              />
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <Switch
                  checked={editingField.required}
                  onCheckedChange={(checked) => setEditingField({ ...editingField, required: checked })}
                />
                <Label>Required Field</Label>
              </div>
              <div className="flex items-center space-x-2">
                <Switch
                  checked={editingField.isActive}
                  onCheckedChange={(checked) => setEditingField({ ...editingField, isActive: checked })}
                />
                <Label>Active</Label>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-4">
              <Button 
                variant="outline" 
                onClick={() => {
                  setEditingField(null);
                  setIsNewField(false);
                }}
              >
                Cancel
              </Button>
              <Button onClick={handleFieldSave}>
                <Save className="w-4 h-4 mr-2" />
                Save Field
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
};

export default CustomFieldsConfig;
